import type { Node, Transform } from 'jscodeshift';
import { readFileSync } from 'node:fs';
import path, { normalize } from 'node:path';
import { cwd } from 'node:process';
import { groupBy } from 'ramda';

const COLUMN_MODE = false;

function prependLineWithIgnoreDirective(line: string): string[] {
  const leadingWhitespaceMatch = /^(\s*)/.exec(line);
  const indentation = leadingWhitespaceMatch ? (leadingWhitespaceMatch[1] ?? '') : '';
  return [`${indentation}// @ts-expect-error - FIXME: Ignored TypeScript error`, `${line}`];
}

function applyIgnoreDirective(line: string, errorIndices: number[]): string[] {
  const leadingWhitespaceMatch = /^(\s*)/.exec(line);
  const indentation = leadingWhitespaceMatch ? (leadingWhitespaceMatch[1] ?? '') : '';

  line = line.trimStart();
  errorIndices = errorIndices.map((index) => index - indentation.length);

  const chunks: string[] = [];
  let lastIndex = 0;
  for (const currentIndex of errorIndices) {
    const chunk = line.slice(lastIndex, currentIndex).trim();
    if (chunk !== '') {
      chunks.push(`${indentation}${chunk}`);
    }
    chunks.push(`${indentation}// @ts-expect-error - FIXME: Ignored TypeScript error`);
    lastIndex = currentIndex;
  }
  chunks.push(indentation + line.slice(lastIndex));
  return chunks;
}

const filePath = path.join(cwd(), 'ts-errors.txt');
const errors = readFileSync(filePath, 'utf8')
  .split('\n')
  .filter((line) => line.match(/\.tsx?\(\d+,\d+\)/))
  .map((row) => {
    const match = row.match(/(.*\.tsx?)\((\d+),(\d+)\): error TS(\d+)/);
    const [_, file = '', line, column, errorCode] = match ?? [];
    return {
      file: normalize(file),
      line: Number(line),
      column: Number(column),
      errorCode: Number(errorCode),
    };
  });

const errorsByFile = groupBy((error) => error.file, errors);

const ignoredErrorCodesSet = new Set([
  6133, // 'x' is declared but its value is never read.
]);

// TODO: make this work
const efficientTransform: Transform = (file, api) => {
  const fileErrors = errorsByFile[file.path] ?? [];
  const errorsByLine = groupBy((error) => error.line.toString(), fileErrors);

  const j = api.jscodeshift;
  const root = j(file.source);

  fileErrors.forEach((error) => {
    if (ignoredErrorCodesSet.has(error.errorCode)) return;

    const lineErrors = errorsByLine[error.line.toString()];
    if (!lineErrors) return;

    const targetNode = root.find(j.Node).filter((path) => {
      const node = path.node;
      const { loc } = node;
      if (!loc) return false;
      return loc.start.line <= error.line && loc.end.line >= error.line;
    });
    
    if (targetNode.length === 0) return;

      targetNode.forEach((path) => {
        j(path).insertBefore(j.commentLine(' @ts-expect-error - FIXME: Ignored TypeScript error', true, false));
      });
  });

  return root.toSource();
}

const legacyTransform: Transform = (file, api) => {
  const fileErrors = errorsByFile[file.path] ?? [];
  const errorsByLine = groupBy((error) => error.line.toString(), fileErrors);

  if (fileErrors.length === 0) {
    api.report('No errors in file', file.path);
    return file.source;
  }

  return file.source
    .split('\n')
    .map<string[]>((line, index) => {
      const lineErrors = errorsByLine[(index + 1).toString()];

      if (!lineErrors) return [line];

      return !COLUMN_MODE ? prependLineWithIgnoreDirective(line) : applyIgnoreDirective(
        line,
        lineErrors.filter((error) => !ignoredErrorCodesSet.has(error.errorCode)).map((error) => error.column - 1),
      );
    })
    .flat()
    .join('\n');
};

export default legacyTransform;
