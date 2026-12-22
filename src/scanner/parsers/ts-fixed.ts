import ts from 'typescript';

/** How much work one file may cost; past it nothing more is called fixed, so the warning stays. */
const BUDGET = 60_000;
const MAX_DEPTH = 40;

const K = ts.SyntaxKind;
/** These give a number or a boolean whatever stands on their sides. */
const PLAIN_RESULT = new Set<ts.SyntaxKind>([
  K.MinusToken, K.AsteriskToken, K.AsteriskAsteriskToken, K.SlashToken, K.PercentToken, K.AmpersandToken, K.BarToken, K.CaretToken,
  K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.LessThanToken, K.GreaterThanToken,
  K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken,
  K.ExclamationEqualsEqualsToken, K.InKeyword, K.InstanceOfKeyword,
]);
/** The result is one side or both. */
const EITHER_SIDE = new Set<ts.SyntaxKind>([K.PlusToken, K.BarBarToken, K.QuestionQuestionToken, K.AmpersandAmpersandToken]);
/** Assignments that can put new text in a variable; the others (`-=`, `*=`) leave a number. */
const TEXT_ASSIGN = new Set<ts.SyntaxKind>([K.EqualsToken, K.PlusEqualsToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.AmpersandAmpersandEqualsToken]);
const LITERALS = new Set<ts.SyntaxKind>([
  K.StringLiteral, K.NumericLiteral, K.BigIntLiteral, K.NoSubstitutionTemplateLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
  K.TypeOfExpression, K.VoidExpression, K.PrefixUnaryExpression, K.PostfixUnaryExpression,
]);

const NUMBER_CALLS = /^(Number|parseInt|parseFloat|BigInt|Boolean|Date\.now|Number\.\w+|Math\.\w+)$/;
const NUMBER_METHODS = new Set(['indexOf', 'lastIndexOf', 'charCodeAt', 'toFixed', 'includes', 'startsWith', 'endsWith', 'getTime']);
const KEEPS_TEXT = new Set(['slice', 'filter', 'reverse', 'sort', 'trim', 'trimStart', 'trimEnd', 'toUpperCase', 'toLowerCase', 'repeat', 'toString', 'at', 'flat', 'find', 'substring', 'split']);
const ADDS_TEXT = new Set(['join', 'concat', 'replace', 'replaceAll', 'padStart', 'padEnd']);
const CHANGES_LIST = new Set(['push', 'unshift', 'splice', 'fill']);
const EACH_ITEM = new Set(['map', 'flatMap', 'forEach', 'filter']);

type Func = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
interface Found { name: ts.Identifier; scope: ts.Node }

const isFunc = (n: ts.Node | undefined): n is Func => !!n && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n));
const within = (n: ts.Node, outer: ts.Node): boolean => n.pos >= outer.pos && n.end <= outer.end;

/** The identifiers a declared name stands for: one, or those inside `{ a, b: [c] }`. */
function boundNames(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return (name.elements as ts.NodeArray<ts.ArrayBindingElement>).flatMap((e) => ts.isBindingElement(e) ? boundNames(e.name) : []);
}

function statementNames(statements: readonly ts.Statement[]): ts.Identifier[] {
  return statements.flatMap((s) => {
    if (ts.isVariableStatement(s)) return s.declarationList.declarations.flatMap((d) => boundNames(d.name));
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) return [s.name];
    return [];
  });
}

/** The names `n` itself declares for the code inside it. */
function namesDeclaredBy(n: ts.Node): ts.Identifier[] {
  if (ts.isFunctionLike(n)) return [...n.parameters.flatMap((p) => boundNames(p.name)), ...(ts.isFunctionExpression(n) && n.name ? [n.name] : [])];
  if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n)) return statementNames(n.statements);
  if (ts.isCaseBlock(n)) return n.clauses.flatMap((c) => statementNames(c.statements));
  if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) {
    return n.initializer && ts.isVariableDeclarationList(n.initializer) ? n.initializer.declarations.flatMap((d) => boundNames(d.name)) : [];
  }
  return ts.isCatchClause(n) && n.variableDeclaration ? boundNames(n.variableDeclaration.name) : [];
}

/** A `var` inside a block belongs to the whole function, which the lookup by blocks does not follow. */
function isHoistedVar(n: ts.Node): n is ts.VariableDeclarationList {
  if (!ts.isVariableDeclarationList(n) || n.flags & ts.NodeFlags.BlockScoped) return false;
  const holder = ts.isVariableStatement(n.parent) ? n.parent.parent : n.parent;
  return !ts.isSourceFile(holder) && !(ts.isBlock(holder) && ts.isFunctionLike(holder.parent));
}

/** Follows `x.a[0].b` outwards from `x`. */
function wholeAccess(n: ts.Node): ts.Node {
  let at = n;
  while ((ts.isPropertyAccessExpression(at.parent) || ts.isElementAccessExpression(at.parent) || ts.isNonNullExpression(at.parent)) && at.parent.expression === at) at = at.parent;
  return at;
}

/** True when the identifier reads or writes a variable, not when it only names a property. */
function isVariable(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === n;
  if (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) return p.name !== n;
  return !(ts.isBindingElement(p) && p.propertyName === n);
}

/**
 * Tells whether an expression can only hold text written in this file (or a number), whatever a user sends.
 * It answers yes only when every way the value is made can be followed; anything unknown is a no.
 */
export class FixedText {
  private uses = new Map<string, ts.Identifier[]>();
  private hoisted = new Set<string>();
  private open = new Set<ts.Node>();
  private known = new Map<ts.Node, boolean>();
  /** Times a variable was taken as fixed because it was already being looked at. */
  private assumed = 0;
  private left = BUDGET;
  private depth = 0;

  constructor(private sf: ts.SourceFile) {
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) {
        const seen = this.uses.get(n.text);
        if (seen) seen.push(n); else this.uses.set(n.text, [n]);
      }
      if (isHoistedVar(n)) for (const d of n.declarations) for (const b of boundNames(d.name)) this.hoisted.add(b.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  isFixed(e: ts.Node | undefined): boolean {
    if (!e) return true; // nothing given: `undefined`
    if (--this.left < 0 || this.depth > MAX_DEPTH) return false;
    this.depth++;
    try { return this.check(e); } finally { this.depth--; }
  }

  private check(e: ts.Node): boolean {
    if (LITERALS.has(e.kind)) return true;
    if (ts.isIdentifier(e)) return this.variable(e);
    if (ts.isTemplateExpression(e)) return e.templateSpans.every((s) => this.isFixed(s.expression));
    if (ts.isConditionalExpression(e)) return this.isFixed(e.whenTrue) && this.isFixed(e.whenFalse);
    if (ts.isBinaryExpression(e)) return this.binary(e);
    if (ts.isCallExpression(e)) return this.call(e);
    if (ts.isPropertyAccessExpression(e)) return (e.name.text === 'length' && this.isList(e.expression)) || this.isFixed(e.expression);
    if (ts.isArrayLiteralExpression(e)) return e.elements.every((x) => this.isFixed(x));
    if (ts.isObjectLiteralExpression(e)) return e.properties.every((p) => this.property(p));
    if (ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)
      || ts.isNonNullExpression(e) || ts.isAwaitExpression(e) || ts.isSpreadElement(e)) return this.isFixed(e.expression);
    return false;
  }

  private binary(e: ts.BinaryExpression): boolean {
    const op = e.operatorToken.kind;
    if (PLAIN_RESULT.has(op)) return true;
    if (op === K.CommaToken) return this.isFixed(e.right);
    return EITHER_SIDE.has(op) && this.isFixed(e.left) && this.isFixed(e.right);
  }

  private property(p: ts.ObjectLiteralElementLike): boolean {
    if (ts.isShorthandPropertyAssignment(p)) return this.variable(p.name);
    if (ts.isSpreadAssignment(p)) return this.isFixed(p.expression);
    if (!ts.isPropertyAssignment(p)) return false;
    return (!ts.isComputedPropertyName(p.name) || this.isFixed(p.name.expression)) && this.isFixed(p.initializer);
  }

  private call(e: ts.CallExpression): boolean {
    const callee = e.expression;
    const name = callee.getText(this.sf);
    if (NUMBER_CALLS.test(name) && !this.lookup(name.split('.')[0], e)) return true;
    if (/^Object\.(keys|values|entries)$/.test(name)) return this.isFixed(e.arguments[0]);
    if (name === 'Array.from') return !!e.arguments[1] && this.returnsFixed(e.arguments[1]);
    if (ts.isIdentifier(callee)) return this.returnsFixed(callee);
    return ts.isPropertyAccessExpression(callee) && this.method(e, callee.name.text, callee.expression);
  }

  private method(e: ts.CallExpression, name: string, on: ts.Expression): boolean {
    if (NUMBER_METHODS.has(name)) return true;
    if (name === 'map' || name === 'flatMap') return this.returnsFixed(e.arguments[0]);
    if (name === 'fill') return /^(new\s+)?Array\(/.test(on.getText(this.sf)) && e.arguments.every((a) => this.isFixed(a));
    if (KEEPS_TEXT.has(name)) return this.isFixed(on);
    return ADDS_TEXT.has(name) && this.isFixed(on) && e.arguments.every((a) => this.isFixed(a));
  }

  /** True for a function of this file (or one written in place) that returns only fixed text. */
  private returnsFixed(f: ts.Node | undefined): boolean {
    const fn = f && ts.isIdentifier(f) ? this.functionNamed(f) : f;
    if (!isFunc(fn) || !fn.body || fn.asteriskToken) return false;
    if (!ts.isBlock(fn.body)) return this.isFixed(fn.body);
    const results: (ts.Expression | undefined)[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isReturnStatement(n)) results.push(n.expression);
      if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit);
    };
    visit(fn.body);
    return results.every((r) => this.isFixed(r));
  }

  private functionNamed(id: ts.Identifier): ts.Node | undefined {
    const p = this.lookup(id.text, id)?.name.parent;
    if (p && ts.isVariableDeclaration(p)) return p.parent.flags & ts.NodeFlags.Const ? p.initializer : undefined;
    return p;
  }

  /** An array made in this file: its length is a number even when its items come from outside. */
  private isList(e: ts.Expression): boolean {
    const d = ts.isIdentifier(e) ? this.lookup(e.text, e)?.name.parent : undefined;
    return !!d && ts.isVariableDeclaration(d) && !!(d.parent.flags & ts.NodeFlags.Const) && !!d.initializer && ts.isArrayLiteralExpression(d.initializer);
  }

  private lookup(name: string, from: ts.Node): Found | undefined {
    for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
      this.left--;
      const id = namesDeclaredBy(scope).find((d) => d.text === name);
      if (id) return { name: id, scope };
    }
    return undefined;
  }

  private variable(id: ts.Identifier): boolean {
    if (id.text === 'undefined') return true;
    const found = this.hoisted.has(id.text) ? undefined : this.lookup(id.text, id);
    if (!found) return false; // imported, global, or a `var` that moves
    const known = this.known.get(found.name);
    if (known !== undefined) return known;
    if (this.open.has(found.name)) { this.assumed++; return true; } // `sql = sql + …`: decided by the other parts
    const before = this.assumed;
    this.open.add(found.name);
    const fixed = this.startsFixed(found.name) && this.staysFixed(found);
    this.open.delete(found.name);
    // a yes that leans on another variable still being looked at is not a yes for good
    if (!fixed || this.assumed === before || !this.open.size) this.known.set(found.name, fixed);
    return fixed;
  }

  /** What the variable holds first. */
  private startsFixed(name: ts.Identifier): boolean {
    let d: ts.Node = name.parent;
    for (; ts.isBindingElement(d); d = d.parent.parent) if (!this.isFixed(d.initializer)) return false;
    if (ts.isParameter(d)) return this.isFixed(d.initializer) && this.parameter(d);
    if (!ts.isVariableDeclaration(d)) return false;
    const loop = d.parent.parent;
    if (ts.isForOfStatement(loop) || ts.isForInStatement(loop)) return this.isFixed(loop.expression);
    return !ts.isCatchClause(d.parent as ts.Node) && this.isFixed(d.initializer);
  }

  /** A parameter is fixed when every call that can reach it is in sight and passes fixed text. */
  private parameter(p: ts.ParameterDeclaration): boolean {
    const fn = p.parent;
    if (!isFunc(fn) || p.dotDotDotToken) return false;
    const at = fn.parameters.indexOf(p);
    if (ts.isCallExpression(fn.parent)) return this.callbackParameter(fn.parent, at);
    const holder = ts.isFunctionDeclaration(fn) ? fn : fn.parent;
    if (!ts.isFunctionDeclaration(holder) && !(ts.isVariableDeclaration(holder) && holder.parent.flags & ts.NodeFlags.Const)) return false;
    const named = holder.name;
    if (!named || !ts.isIdentifier(named)) return false;
    if (ts.getCombinedModifierFlags(holder) & ts.ModifierFlags.Export) return false;
    const found = this.lookup(named.text, named);
    return !!found && this.usesOf(found).every((u) => {
      const c = u.parent;
      return ts.isCallExpression(c) && c.expression === u && !c.arguments.some(ts.isSpreadElement) && this.isFixed(c.arguments[at]);
    });
  }

  /** `list.map((item, index) => …)`: the item is as fixed as the list, the index is a number. */
  private callbackParameter(call: ts.CallExpression, at: number): boolean {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (callee.getText(this.sf) === 'Array.from') return at === 1;
    return EACH_ITEM.has(callee.name.text) && (at === 1 || (at === 0 && this.isFixed(callee.expression)));
  }

  private usesOf(found: Found): ts.Identifier[] {
    const all = this.uses.get(found.name.text) ?? [];
    if (all.length > 2000) { this.left = 0; return []; }
    return all.filter((u) => u !== found.name && within(u, found.scope) && isVariable(u) && this.lookup(u.text, u)?.name === found.name);
  }

  /** Nothing puts other text in the variable later. */
  private staysFixed(found: Found): boolean {
    const d = found.name.parent;
    const init = ts.isVariableDeclaration(d) ? d.initializer : undefined;
    const holdsMore = !!init && (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init));
    return this.usesOf(found).every((u) => this.harmless(u, holdsMore)) && this.left > 0;
  }

  private harmless(u: ts.Identifier, holdsMore: boolean): boolean {
    const whole = wholeAccess(u);
    const p = whole.parent;
    if (ts.isBinaryExpression(p) && p.left === whole && TEXT_ASSIGN.has(p.operatorToken.kind)) return this.isFixed(p.right);
    if (ts.isCallExpression(p) && p.expression === whole) return this.harmlessCall(p, whole);
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === whole) return false;
    if (this.isUnpackedInto(whole)) return false;
    // a list or object handed on under another name can be changed there
    return !(holdsMore && whole === u && this.isHandedOn(p, u));
  }

  private harmlessCall(call: ts.CallExpression, callee: ts.Node): boolean {
    return !ts.isPropertyAccessExpression(callee) || !CHANGES_LIST.has(callee.name.text) || call.arguments.every((a) => this.isFixed(a));
  }

  private isHandedOn(p: ts.Node, u: ts.Node): boolean {
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) return true;
    if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.initializer === u;
    return ts.isShorthandPropertyAssignment(p) || ts.isArrayLiteralExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === K.EqualsToken);
  }

  /** `[a, b] = other` and `({ a } = other)`. */
  private isUnpackedInto(n: ts.Node): boolean {
    let at = n;
    while (ts.isArrayLiteralExpression(at.parent) || ts.isObjectLiteralExpression(at.parent) || ts.isPropertyAssignment(at.parent)
      || ts.isShorthandPropertyAssignment(at.parent) || ts.isSpreadElement(at.parent)) at = at.parent;
    const p = at.parent;
    if (at === n) return false;
    return (ts.isBinaryExpression(p) && p.left === at && p.operatorToken.kind === K.EqualsToken) || (ts.isForOfStatement(p) && p.initializer === at);
  }
}
