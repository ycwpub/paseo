import { posix as path } from "node:path";
import ts from "typescript";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function refersToNewModule(file, specifier, addedPaths, knownPaths) {
  if (!ts.isStringLiteral(specifier) || !/^\.\.?\//u.test(specifier.text)) return false;
  const resolved = path.join(path.dirname(file), specifier.text);
  const ext = path.extname(resolved);
  const candidates = ext
    ? [
        resolved,
        ...(
          {
            ".js": [".ts", ".tsx", ".d.ts"],
            ".mjs": [".mts", ".d.mts"],
            ".cjs": [".cts", ".d.cts"],
          }[ext] ?? []
        ).map((replacement) => resolved.slice(0, -ext.length) + replacement),
      ]
    : [
        resolved,
        ...[...SOURCE_EXTENSIONS, ".d.ts", ".json"].flatMap((suffix) => [
          `${resolved}${suffix}`,
          `${resolved}/index${suffix}`,
        ]),
      ];
  const known = candidates.filter((candidate) => knownPaths.has(candidate));
  return known.length === 1 && addedPaths.has(known[0]);
}

function isReference(node) {
  return (
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) && !node.questionDotToken && isReference(node.expression))
  );
}

function isValue(node) {
  return (
    isReference(node) ||
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(
      node.kind,
    )
  );
}

function collectNewBindings(source, addedPaths, knownPaths, allowWholeLines) {
  const newBindings = new Map();
  for (const statement of source.statements) {
    if (
      !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ||
      !statement.moduleSpecifier ||
      !refersToNewModule(source.fileName, statement.moduleSpecifier, addedPaths, knownPaths) ||
      !allowWholeLines(statement) ||
      !ts.isImportDeclaration(statement)
    )
      continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) newBindings.set(clause.name.text, clause.name);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        if (!element.isTypeOnly) newBindings.set(element.name.text, element.name);
      }
    }
  }
  return newBindings;
}

// Reject shadowed names conservatively before treating a call or mount as an import use.
function removeShadowedBindings(source, newBindings) {
  function dropShadowedBindings(node) {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportEqualsDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      newBindings.get(node.name.text) !== node.name
    ) {
      newBindings.delete(node.name.text);
    }
    ts.forEachChild(node, dropShadowedBindings);
  }
  dropShadowedBindings(source);
}

function collectDirectCalls(source, newBindings, allowWholeLines) {
  for (const statement of source.statements) {
    if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)) {
      const call = statement.expression;
      if (
        ts.isIdentifier(call.expression) &&
        newBindings.has(call.expression.text) &&
        !call.questionDotToken &&
        call.arguments.every(isValue)
      )
        allowWholeLines(statement);
    }
  }
}

function collectJsxMounts(source, newBindings, allowWholeLines) {
  function visit(node) {
    if (
      ts.isJsxSelfClosingElement(node) &&
      ts.isJsxElement(node.parent) &&
      ts.isIdentifier(node.tagName) &&
      /^[A-Z]/u.test(node.tagName.text) &&
      newBindings.has(node.tagName.text) &&
      node.attributes.properties.every(
        (prop) =>
          ts.isJsxAttribute(prop) &&
          (!prop.initializer ||
            ts.isStringLiteral(prop.initializer) ||
            (ts.isJsxExpression(prop.initializer) &&
              prop.initializer.expression &&
              isValue(prop.initializer.expression))),
      )
    )
      allowWholeLines(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function matchesBaseline(lines, baseline, allowed) {
  let previous = 0;
  for (let line = 0; line < lines.length; ) {
    if (lines[line] === baseline[previous]) {
      previous++;
      line++;
    } else {
      const next = allowed.get(line);
      if (next === undefined) return false;
      line = next;
    }
  }
  return previous === baseline.length;
}

export function isThinIntegration({
  path: file,
  before,
  after,
  addedPaths,
  knownPaths = addedPaths,
  additions,
  deletions,
}) {
  if (
    deletions !== 0 ||
    additions < 1 ||
    additions >= 5 ||
    !SOURCE_EXTENSIONS.includes(path.extname(file))
  )
    return false;
  const lines = after.split("\n");
  const baseline = before.split("\n");
  if (lines.length - baseline.length !== additions) return false;

  const source = ts.createSourceFile(file, after, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) return false;
  const allowed = new Map();
  function allowWholeLines(node) {
    const start = source.getLineAndCharacterOfPosition(node.getStart(source));
    const end = source.getLineAndCharacterOfPosition(node.end);
    if (
      lines[start.line].slice(0, start.character).trim() ||
      lines[end.line].slice(end.character).trim()
    )
      return false;
    allowed.set(start.line, end.line + 1);
    return true;
  }
  const newBindings = collectNewBindings(source, addedPaths, knownPaths, allowWholeLines);
  if (newBindings.size) {
    removeShadowedBindings(source, newBindings);
    collectDirectCalls(source, newBindings, allowWholeLines);
    collectJsxMounts(source, newBindings, allowWholeLines);
  }
  return matchesBaseline(lines, baseline, allowed);
}
