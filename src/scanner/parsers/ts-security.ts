import ts from 'typescript';
import type { SecurityMarker } from '../ir.js';
import { FixedText } from './ts-fixed.js';

type Marker = Omit<SecurityMarker, 'line'> & { at: ts.Node };

const SQL_CALLS = new Set(['query', 'execute', 'raw', 'sql']);
const GLOBALS = /^(window|globalThis|global|self)$/;

/** Rules that need the syntax tree: what is called, and with what, decides whether there is a finding. */
export function treeMarkers(sf: ts.SourceFile): Marker[] {
  const out: Marker[] = [];
  let fixed: FixedText | undefined;
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const name = calledName(n);
      if (isEval(n.expression)) out.push({ at: n, rule: 'dangerous-eval', message: 'eval() executes dynamic code', severity: 'high', category: 'injection' });
      const sql = name && SQL_CALLS.has(name.text) ? n.arguments[0] : undefined;
      if (name && sql && ts.isTemplateExpression(sql) && !(fixed ??= new FixedText(sf)).isFixed(sql)) {
        out.push({ at: name, rule: 'sql-string-interpolation', message: 'SQL built with string interpolation (injection risk)', severity: 'high', category: 'injection' });
      }
      if (isJwt(n, 'decode') && !isVerifiedToo(n)) out.push({ at: n, rule: 'jwt-decode-without-verify', message: 'jwt.decode() does not verify signatures', severity: 'low', category: 'auth' });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const calledName = (n: ts.CallExpression): ts.MemberName | undefined => ts.isPropertyAccessExpression(n.expression) ? n.expression.name : undefined;

/** The language's own eval — `eval(x)`, `(0, eval)(x)`, `window.eval(x)` — not a method that shares its name. */
function isEval(callee: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(callee)) return isEval(callee.expression);
  if (ts.isBinaryExpression(callee)) return callee.operatorToken.kind === ts.SyntaxKind.CommaToken && isEval(callee.right);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 'eval' && ts.isIdentifier(callee.expression) && GLOBALS.test(callee.expression.text);
  return ts.isIdentifier(callee) && callee.text === 'eval';
}

const isJwt = (n: ts.Node, method: string): n is ts.CallExpression => ts.isCallExpression(n) && calledName(n)?.text === method
  && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'jwt';

/** Reading the header first, to pick the key, is how a token is verified: the same function then verifies the same token. */
function isVerifiedToo(decode: ts.CallExpression): boolean {
  const token = decode.arguments[0]?.getText();
  let fn: ts.Node | undefined = decode.parent;
  while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
  const verifies = (n: ts.Node): boolean => (isJwt(n, 'verify') && n.pos > decode.pos && n.arguments[0]?.getText() === token) || !!ts.forEachChild(n, verifies);
  return !!fn && !!token && verifies(fn);
}
