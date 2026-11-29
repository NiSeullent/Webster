/**
 * JSON Schema (draft 2020-12) for WIR 1.0 documents and .wvb envelopes.
 *
 * The schema captures the *structural* rules of docs/spec/wir.md. Referential
 * rules (scopes, names, recursion, arity, limits) are only enforced by
 * validateWir(); a document that passes validateWir() always passes this schema.
 * The build also writes this object to dist/wir.schema.json.
 */

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/$defs/${name}` });
const obj = (required: Record<string, Schema>, optional: Record<string, Schema> = {}): Schema => ({
  type: 'object',
  required: Object.keys(required),
  properties: { ...required, ...optional },
  additionalProperties: false,
});
const konst = (v: unknown): Schema => ({ const: v });
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const map = (values: Schema, propertyNames?: Schema): Schema => ({
  type: 'object',
  additionalProperties: values,
  ...(propertyNames ? { propertyNames } : {}),
});
const oneOfEnum = (values: readonly string[]): Schema => ({ enum: [...values] });

const IDENT = '^[A-Za-z_][A-Za-z0-9_]*$';
/** Page ids: identifiers of at most 64 characters (wir.md §3.6). */
const PAGE_ID = '^[A-Za-z_][A-Za-z0-9_]{0,63}$';
/** Form ids (wir.md §7.1, host.ts webster.form.submit). */
const FORM_ID = '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$';
const QUALIFIED = '^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*$';
const COMPONENT = '^[A-Z][A-Za-z0-9_]*$';
const COLOR = '^#[0-9A-F]{8}$';
const SHA = '^[0-9a-f]{64}$';
const UNITS = ['px', '%', 'vw', 'vh', 'svh', 'fr', 'em'];
const CATS = ['color', 'space', 'radius', 'size', 'font', 'type', 'shadow', 'motion', 'opacity', 'z'];
const BUILTINS = [
  'len', 'upper', 'lower', 'trim', 'concat', 'join', 'split', 'contains', 'starts_with', 'ends_with', 'replace',
  'slice', 'reverse', 'min', 'max', 'abs', 'round', 'floor', 'ceil', 'clamp', 'format_number', 'format_date',
  'now', 'today', 'url', 'rgba', 'mix', 'if_none', 'is_none', 'range', 'keys', 'values', 'count', 'sum', 'sort',
  'sort_by', 'filter_by', 'first', 'last', 'str', 'to_int', 'to_float', 'px',
];
const PLATFORM_ACTIONS = [
  'webster.follow', 'webster.unfollow', 'webster.friend.request', 'webster.react', 'webster.bookmark',
  'webster.collection.add', 'webster.comment.open', 'webster.guestbook.open', 'webster.guestbook.sign',
  'webster.dm.open', 'webster.form.submit', 'webster.cart.add', 'webster.checkout', 'webster.booking.request',
  'webster.site.open', 'webster.profile.open', 'webster.story.open',
];
const PRIMS = [
  'bool', 'int', 'float', 'string', 'color', 'length', 'duration', 'angle', 'url', 'image', 'video', 'audio',
  'asset', 'shadow', 'textstyle', 'element', 'none',
];

const span: Schema = { type: 'array', prefixItems: [{ type: 'integer', minimum: 0 }, { type: 'integer', minimum: 0 }, { type: 'integer', minimum: 0 }], minItems: 3, maxItems: 3 };

const lit = (t: string, v: Schema): Schema => obj({ k: konst('lit'), t: konst(t), v });

const colorValue: Schema = obj({ $t: konst('color'), hex: str({ pattern: COLOR }) }, { token: str() });
const lengthValue: Schema = obj({ $t: konst('length'), value: { type: 'number' }, unit: oneOfEnum(UNITS) }, { token: str() });

export const wirSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://webster.dev/schema/wir-1.0.json',
  title: 'WIR 1.0 document',
  ...ref('Document'),
  $defs: {
    Document: obj(
      {
        wir: konst('1.0'),
        lang: str({ pattern: '^(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})$' }),
        site: ref('Site'),
        design: ref('Design'),
        types: map(ref('Type'), { pattern: QUALIFIED }),
        consts: arr(ref('Const')),
        state: arr(ref('StateVar')),
        actions: arr(ref('Action')),
        components: map(ref('Component'), { pattern: QUALIFIED }),
        pages: arr(ref('Page'), { minItems: 1, maxItems: 50 }),
        assets: arr(ref('Asset'), { maxItems: 1000 }),
      },
      { sources: arr(str({ minLength: 1 })) },
    ),
    Site: obj(
      {
        title: str({ minLength: 1, maxLength: 120 }),
        kind: oneOfEnum(['profile', 'story', 'portfolio', 'business', 'page']),
        lang: str({ pattern: '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$' }),
      },
      {
        description: str({ maxLength: 500 }),
        visibility: oneOfEnum(['public', 'unlisted', 'followers', 'friends', 'private']),
        cover: ref('AssetExpr'),
        tags: arr(str({ minLength: 1, maxLength: 40, pattern: '^[^\\s#,/A-Z]+$' }), { maxItems: 10 }),
        template: obj({ name: str({ pattern: IDENT }), from: str({ minLength: 1 }) }),
        storyHours: { type: 'integer', minimum: 1, maximum: 168 },
      },
    ),
    Design: obj({
      name: str({ pattern: IDENT }),
      chain: arr(str({ pattern: IDENT }), { minItems: 1, maxItems: 9 }),
      baseVersion: str({ pattern: '^(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})$' }),
      supports: obj({ dark: { type: 'boolean' } }),
      colorMode: oneOfEnum(['auto', 'light', 'dark']),
      tokens: ref('TokenTable'),
      modes: map(ref('TokenTable'), { enum: ['dark', 'highContrast', 'dark+highContrast'] }),
      fonts: arr(
        obj(
          { family: str({ minLength: 1 }), source: oneOfEnum(['catalog', 'asset']), weights: arr({ type: 'integer', minimum: 1, maximum: 1000 }), italic: { type: 'boolean' } },
          { ref: str() },
        ),
      ),
    }),
    TokenTable: {
      type: 'object',
      propertyNames: { pattern: `^(${CATS.join('|')})\\.[A-Za-z_][A-Za-z0-9_]*$` },
      patternProperties: {
        '^color\\.': colorValue,
        '^(space|radius|size)\\.': lengthValue,
        '^font\\.': { anyOf: [str({ minLength: 1 }), arr(str({ minLength: 1 }), { minItems: 1 })] },
        '^type\\.': obj(
          {
            family: { anyOf: [str({ minLength: 1 }), arr(str({ minLength: 1 }), { minItems: 1 })] },
            size: lengthValue,
            weight: { type: 'integer', minimum: 1, maximum: 1000 },
            line: { type: 'number' },
          },
          { tracking: lengthValue, italic: { type: 'boolean' } },
        ),
        '^shadow\\.': arr(obj({ x: lengthValue, y: lengthValue, blur: lengthValue, spread: lengthValue, color: colorValue }), { maxItems: 8 }),
        '^motion\\.': {
          anyOf: [
            obj({ $t: konst('duration'), ms: { type: 'integer', minimum: 0, maximum: 600000 } }, { token: str() }),
            str({ pattern: '^(linear|cubic-bezier\\(.*\\))$' }),
          ],
        },
        '^opacity\\.': { type: 'number', minimum: 0, maximum: 1 },
        '^z\\.': { type: 'integer', minimum: -1000, maximum: 1000 },
      },
    },
    Type: {
      oneOf: [
        obj({ t: oneOfEnum(PRIMS) }),
        obj({ t: oneOfEnum(['list', 'map', 'optional']), of: ref('Type') }),
        obj({ t: konst('record'), fields: map(ref('Type'), { pattern: IDENT }) }),
        obj({ t: konst('union'), members: arr(ref('Type'), { minItems: 2 }) }),
        obj({ t: konst('literal'), value: str() }),
        obj({ t: konst('ref'), name: str({ pattern: QUALIFIED }) }),
      ],
    },
    Param: obj({ name: str({ pattern: IDENT }), type: ref('Type') }, { default: ref('Expr') }),
    StateVar: obj({ name: str({ pattern: IDENT }), type: ref('Type'), init: ref('Expr') }),
    Const: obj({ name: str({ pattern: QUALIFIED }), type: ref('Type'), value: ref('Expr') }),
    Action: obj({ name: str({ pattern: IDENT }), params: arr(ref('Param')), body: arr(ref('Stmt')) }),
    EventDecl: obj({ name: str({ pattern: IDENT }), params: arr(ref('Param')) }),
    Component: obj(
      {
        name: str({ pattern: QUALIFIED }),
        params: arr(ref('Param')),
        events: arr(ref('EventDecl')),
        slots: arr(str({ pattern: IDENT }), { uniqueItems: true }),
        state: arr(ref('StateVar')),
        actions: arr(ref('Action')),
        body: arr(ref('Node')),
      },
      { source: { type: 'integer', minimum: 0 } },
    ),
    Page: obj(
      {
        id: str({ pattern: PAGE_ID, not: { enum: ['next', 'prev', 'first', 'last'] } }),
        title: str({ maxLength: 120 }),
        slug: str({ pattern: '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$' }),
        state: arr(ref('StateVar')),
        actions: arr(ref('Action')),
        body: arr(ref('Node')),
      },
      {
        options: obj({}, {
          transition: oneOfEnum(['auto', 'none', 'slide', 'fade', 'zoom']),
          colorMode: oneOfEnum(['auto', 'light', 'dark']),
          hidden: { type: 'boolean' },
        }),
        span,
      },
    ),
    Asset: obj(
      {
        id: str({ pattern: '^(?:ast_[0-9A-HJKMNP-TV-Z]{26}|a(?:0|[1-9][0-9]{0,5}))$' }),
        path: str({ minLength: 1, maxLength: 512 }),
        kind: oneOfEnum(['image', 'video', 'audio', 'font', 'file']),
      },
      {
        mime: str(),
        sha256: str({ pattern: SHA }),
        bytes: { type: 'integer', minimum: 0 },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        alt: str({ maxLength: 1000 }),
        placeholder: str({ maxLength: 200 }),
        dominant: str({ pattern: COLOR }),
        durationMs: { type: 'integer', minimum: 0 },
      },
    ),
    // ---- expressions
    Expr: {
      oneOf: [
        ref('Literal'),
        obj({ k: konst('var'), scope: oneOfEnum(['const', 'site', 'page', 'prop', 'comp', 'local']), name: str({ pattern: QUALIFIED }) }),
        obj({ k: konst('event') }),
        obj({ k: konst('result') }),
        obj({ k: konst('viewer') }),
        obj({ k: konst('siteinfo') }),
        obj({ k: konst('tok'), cat: oneOfEnum(CATS), name: str({ pattern: IDENT }) }),
        ref('AssetExpr'),
        obj({ k: konst('get'), obj: ref('Expr'), key: str({ pattern: IDENT }) }, { opt: { type: 'boolean' } }),
        obj({ k: konst('idx'), obj: ref('Expr'), index: ref('Expr') }),
        obj({ k: konst('un'), op: oneOfEnum(['!', 'neg']), x: ref('Expr') }),
        obj({ k: konst('bin'), op: oneOfEnum(['+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>=', '&&', '||', '??']), l: ref('Expr'), r: ref('Expr') }),
        obj({ k: konst('cond'), test: ref('Expr'), then: ref('Expr'), else: ref('Expr') }),
        obj({ k: konst('list'), items: arr(ref('Expr')) }),
        obj({ k: konst('rec'), fields: map(ref('Expr')) }),
        obj({ k: konst('str'), parts: arr({ anyOf: [str(), ref('Expr')] }) }),
        obj({ k: konst('call'), fn: oneOfEnum(BUILTINS), args: arr(ref('Expr')) }),
      ],
    },
    AssetExpr: obj({ k: konst('asset'), id: str() }),
    Literal: {
      oneOf: [
        lit('none', { type: 'null' }),
        lit('bool', { type: 'boolean' }),
        lit('int', { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 }),
        lit('float', { type: 'number' }),
        lit('string', str()),
        lit('color', str({ pattern: COLOR })),
        obj({ k: konst('lit'), t: konst('length'), v: { type: 'number' }, unit: oneOfEnum(UNITS) }),
        lit('duration', { type: 'number' }),
        lit('angle', { type: 'number' }),
        lit('url', str({ pattern: '^(?:https?://[^\\s/?#]+|mailto:|tel:|webster:)' })),
        lit('enum', str({ pattern: IDENT })),
      ],
    },
    // ---- statements
    Target: obj(
      { scope: oneOfEnum(['site', 'page', 'comp']), name: str({ pattern: IDENT }) },
      { path: arr({ oneOf: [obj({ key: str({ pattern: IDENT }) }), obj({ index: ref('Expr') })] }) },
    ),
    Stmts: arr(ref('Stmt')),
    Stmt: {
      oneOf: [
        obj({ s: konst('set'), target: ref('Target'), value: ref('Expr') }),
        obj({ s: konst('toggle'), target: ref('Target') }),
        obj({ s: konst('append'), target: ref('Target'), value: ref('Expr') }),
        obj({ s: konst('remove'), target: ref('Target'), value: ref('Expr') }),
        obj({ s: konst('remove'), target: ref('Target'), at: ref('Expr') }),
        obj({ s: konst('navigate'), to: konst('page'), page: str({ pattern: IDENT }) }),
        obj({ s: konst('navigate'), to: oneOfEnum(['next', 'prev', 'first', 'last']) }),
        obj({ s: konst('open'), url: ref('Expr') }),
        obj({ s: konst('share'), target: oneOfEnum(['site', 'page', 'story']) }),
        obj({ s: konst('share'), target: konst('url'), url: ref('Expr') }),
        obj({ s: konst('copy'), value: ref('Expr') }),
        obj({ s: konst('toast'), message: ref('Expr') }, { tone: oneOfEnum(['neutral', 'info', 'success', 'warning', 'danger']) }),
        obj({ s: konst('emit'), event: str({ pattern: IDENT }), payload: map(ref('Expr')) }),
        obj({ s: konst('call'), scope: oneOfEnum(['site', 'page', 'comp']), action: str({ pattern: IDENT }), args: arr(ref('Expr')) }),
        obj({ s: konst('invoke'), action: oneOfEnum(PLATFORM_ACTIONS), args: map(ref('Expr'), { pattern: IDENT }) }),
        obj({ s: konst('if'), branches: arr(obj({ test: ref('Expr'), body: ref('Stmts') }), { minItems: 1 }) }, { else: ref('Stmts') }),
      ],
    },
    // ---- nodes
    PropValue: { anyOf: [ref('Expr'), obj({ k: konst('bind'), target: ref('Target') })] },
    Props: map(ref('PropValue'), { pattern: IDENT }),
    Handlers: map(ref('Stmts'), { pattern: IDENT }),
    Nodes: arr(ref('Node')),
    Slots: map(ref('Nodes'), { pattern: IDENT }),
    Node: {
      oneOf: [
        obj({ n: konst('el'), type: str({ pattern: COMPONENT }), props: ref('Props') }, { key: ref('Expr'), on: ref('Handlers'), children: ref('Nodes'), slots: ref('Slots'), span }),
        obj({ n: konst('use'), component: str({ pattern: QUALIFIED }), props: ref('Props') }, { key: ref('Expr'), on: ref('Handlers'), slots: ref('Slots'), span }),
        obj({ n: konst('text'), value: ref('Expr') }, { span }),
        obj({ n: konst('if'), branches: arr(obj({ test: ref('Expr'), body: ref('Nodes') }), { minItems: 1 }) }, { else: ref('Nodes'), span }),
        obj({ n: konst('for'), each: ref('Expr'), as: str({ pattern: IDENT }), body: ref('Nodes') }, { index: str({ pattern: IDENT }), key: ref('Expr'), span }),
        obj({ n: konst('slot'), name: str({ pattern: IDENT }) }, { fallback: ref('Nodes'), span }),
      ],
    },
    // ---- bundle
    Manifest: obj(
      {
        wir: konst('1.0'),
        compiler: obj({ name: str(), version: str() }),
        sourceHash: str({ pattern: SHA }),
        contentHash: str({ pattern: SHA }),
        sizes: obj({ wir: { type: 'integer', minimum: 0 }, sources: { type: 'integer', minimum: 0 } }),
        assets: arr(obj({ id: str(), path: str() }, { sha256: str({ pattern: SHA }), mime: str(), bytes: { type: 'integer', minimum: 0 } })),
        pages: arr(obj({ id: str({ pattern: PAGE_ID }), title: str() })),
        components: arr(str({ pattern: COMPONENT }), { uniqueItems: true }),
        forms: arr(str({ pattern: FORM_ID }), { uniqueItems: true }),
      },
      {
        siteId: str({ pattern: '^sit_[0-9A-HJKMNP-TV-Z]{26}$' }),
        buildId: str({ pattern: '^bld_[0-9A-HJKMNP-TV-Z]{26}$' }),
        minRuntime: str({ pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+$' }),
      },
    ),
    Envelope: obj({ format: konst('wvb'), version: konst(1), manifest: ref('Manifest'), wir: ref('Document') }),
  },
} as const;

/** Schema for the decompressed .wvb envelope. */
export const bundleEnvelopeSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://webster.dev/schema/wvb-1.json',
  title: '.wvb envelope v1',
  $ref: '#/$defs/Envelope',
  $defs: wirSchema.$defs,
} as const;
