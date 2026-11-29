/** Input components: Form, TextField, TextArea, Toggle, Checkbox, Select, Option, Slider (IME-safe, R-8.6). */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { t, textStyle } from '@webster/runtime';
import { domId } from '../context.js';
import { renderChildren, type NodeProps } from '../render.js';
import { textCss } from '../styles.js';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

interface FormApi {
  submit(): void;
}
const FormContext = createContext<FormApi | null>(null);

export function Form(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const gap = (node.props.gap as { value?: number } | undefined)?.value ?? 12;
  const api: FormApi = { submit: () => node.handlers.submit && ctx.dispatch(node, 'submit', {}, true, path) };
  return (
    <FormContext.Provider value={api}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          api.submit();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap }}
        data-wv-key={path}
      >
        {renderChildren(node, ctx, path, 'column')}
      </form>
    </FormContext.Provider>
  );
}

function FieldFrame({ p, id, children }: { p: NodeProps; id: string; children: ReactNode }): ReactNode {
  const { node, ctx } = p;
  const label = String(node.props.label ?? '');
  const helper = typeof node.props.helper === 'string' ? node.props.helper : undefined;
  const error = typeof node.props.error === 'string' ? node.props.error : undefined;
  const lab = textCss(textStyle('Text', {}, ctx.theme, ctx.appearance, 'label'), ctx.scopeFont);
  const cap = textCss(textStyle('Text', {}, ctx.theme, ctx.appearance, 'caption'), ctx.scopeFont);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }} data-wv-key={p.path}>
      <label htmlFor={id} style={lab}>
        {label}
        {node.props.required === true ? <span aria-hidden="true"> *</span> : null}
      </label>
      {children}
      {error ? (
        <span id={`${id}-err`} role="alert" style={{ ...cap, color: ctx.theme.color('danger') }}>
          {error}
        </span>
      ) : helper ? (
        <span id={`${id}-help`} style={{ ...cap, color: ctx.theme.color('muted') }}>
          {helper}
        </span>
      ) : null}
    </div>
  );
}

/** Uncontrolled DOM field synchronised from the runtime value except while composing (R-8.5, R-8.6). */
function useTextField(p: NodeProps): {
  ref: RefObject<(HTMLInputElement & HTMLTextAreaElement) | null>;
  handlers: Record<string, unknown>;
} {
  const { node, ctx, path } = p;
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const value = typeof node.props.value === 'string' ? node.props.value : '';
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (el && !composing.current && el.value !== value) el.value = value;
  }, [value]);
  const send = (v: string): void => {
    if (node.handlers.change) ctx.dispatch(node, 'change', { value: v }, true, path);
  };
  return {
    ref,
    handlers: {
      defaultValue: value,
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: (e: { currentTarget: { value: string } }) => {
        composing.current = false;
        send(e.currentTarget.value);
      },
      onInput: (e: { currentTarget: { value: string }; nativeEvent: { isComposing?: boolean } }) => {
        if (composing.current || e.nativeEvent.isComposing) return;
        send(e.currentTarget.value);
      },
      onFocus: () => {
        ctx.onGestureCapture(false);
        if (node.handlers.focus) ctx.dispatch(node, 'focus', {}, true, path);
      },
      onBlur: () => node.handlers.blur && ctx.dispatch(node, 'blur', {}, true, path),
    },
  };
}

const KIND_INPUT: Record<string, { type: string; inputMode?: 'email' | 'tel' | 'url' | 'decimal'; autoComplete?: string }> = {
  text: { type: 'text' },
  email: { type: 'email', inputMode: 'email', autoComplete: 'email' },
  tel: { type: 'tel', inputMode: 'tel', autoComplete: 'tel' },
  url: { type: 'url', inputMode: 'url' },
  number: { type: 'text', inputMode: 'decimal' },
  search: { type: 'search' },
};

export function TextField(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const id = domId(ctx, path, 'in');
  const { ref, handlers } = useTextField(p);
  const form = useContext(FormContext);
  const kind = KIND_INPUT[String(node.props.kind ?? 'text')] ?? KIND_INPUT.text!;
  const error = typeof node.props.error === 'string';
  const helper = typeof node.props.helper === 'string';
  return (
    <FieldFrame p={p} id={id}>
      <input
        ref={ref}
        id={id}
        className="wv-input"
        {...kind}
        name={typeof node.props.name === 'string' ? node.props.name : undefined}
        placeholder={typeof node.props.placeholder === 'string' ? node.props.placeholder : undefined}
        maxLength={typeof node.props.maxLength === 'number' ? node.props.maxLength : undefined}
        required={node.props.required === true}
        aria-required={node.props.required === true || undefined}
        aria-invalid={error || undefined}
        aria-describedby={error ? `${id}-err` : helper ? `${id}-help` : undefined}
        disabled={node.props.disabled === true}
        style={textCss(textStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont)}
        {...handlers}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (node.handlers.submit) ctx.dispatch(node, 'submit', { value: e.currentTarget.value }, true, path);
          form?.submit();
        }}
      />
    </FieldFrame>
  );
}

export function TextArea(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const id = domId(ctx, path, 'in');
  const { ref, handlers } = useTextField(p);
  const error = typeof node.props.error === 'string';
  return (
    <FieldFrame p={p} id={id}>
      <textarea
        ref={ref}
        id={id}
        className="wv-input"
        rows={typeof node.props.rows === 'number' ? node.props.rows : 3}
        name={typeof node.props.name === 'string' ? node.props.name : undefined}
        placeholder={typeof node.props.placeholder === 'string' ? node.props.placeholder : undefined}
        maxLength={typeof node.props.maxLength === 'number' ? node.props.maxLength : undefined}
        aria-required={node.props.required === true || undefined}
        aria-invalid={error || undefined}
        aria-describedby={error ? `${id}-err` : typeof node.props.helper === 'string' ? `${id}-help` : undefined}
        disabled={node.props.disabled === true}
        style={{ ...textCss(textStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont), resize: 'vertical' }}
        {...handlers}
      />
    </FieldFrame>
  );
}

export function Toggle(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const on = node.props.value === true;
  const disabled = node.props.disabled === true;
  const id = domId(ctx, path, 'sw');
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 }} data-wv-key={path}>
      <label htmlFor={id} style={textCss(textStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont)}>
        {String(node.props.label ?? '')}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={on}
        disabled={disabled}
        className="wv-hit"
        onClick={() => node.handlers.change && ctx.dispatch(node, 'change', { value: !on }, true, path)}
        style={{ width: 52, height: 32, borderRadius: 16, background: on ? ctx.theme.color('primary') : ctx.theme.color('outline'), position: 'relative', flex: 'none', opacity: disabled ? 0.38 : 1 }}
      >
        <span aria-hidden="true" className="wv-fade" style={{ position: 'absolute', top: 4, left: on ? 24 : 4, width: 24, height: 24, borderRadius: 12, background: ctx.theme.color('surface'), transition: ctx.appearance.reducedMotion ? undefined : `left ${ctx.theme.ms('motion.fast')}ms` }} />
      </button>
    </div>
  );
}

export function Checkbox(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const id = domId(ctx, path, 'cb');
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 44 }} data-wv-key={path}>
      <input
        id={id}
        type="checkbox"
        checked={node.props.value === true}
        required={node.props.required === true}
        disabled={node.props.disabled === true}
        name={typeof node.props.name === 'string' ? node.props.name : undefined}
        onChange={(e) => node.handlers.change && ctx.dispatch(node, 'change', { value: e.currentTarget.checked }, true, path)}
        style={{ width: 24, height: 24, accentColor: ctx.theme.color('primary') }}
      />
      <label htmlFor={id} style={textCss(textStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont)}>
        {String(node.props.label ?? '')}
      </label>
    </div>
  );
}

export function Select(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const id = domId(ctx, path, 'sel');
  const value = typeof node.props.value === 'string' ? node.props.value : '';
  const opts = node.children.filter((c) => c.type === 'Option');
  return (
    <FieldFrame p={p} id={id}>
      <select
        id={id}
        className="wv-input"
        value={value}
        required={node.props.required === true}
        disabled={node.props.disabled === true}
        name={typeof node.props.name === 'string' ? node.props.name : undefined}
        onChange={(e) => node.handlers.change && ctx.dispatch(node, 'change', { value: e.currentTarget.value }, true, path)}
        style={textCss(textStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont)}
      >
        <option value="" disabled>
          {typeof node.props.placeholder === 'string' ? node.props.placeholder : t('selectPlaceholder', ctx.uiLang)}
        </option>
        {opts.map((o) => (
          <option key={o.key} value={String(o.props.value ?? '')} disabled={o.props.disabled === true}>
            {String(o.props.label ?? '')}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

/** Option is rendered by Select; standalone it renders nothing visible. */
export function Option(p: NodeProps): ReactNode {
  return <span data-wv-key={p.path} hidden>{String(p.node.props.label ?? '')}</span>;
}

export function Slider(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const id = domId(ctx, path, 'rng');
  const min = typeof node.props.min === 'number' ? node.props.min : 0;
  const max = typeof node.props.max === 'number' ? node.props.max : 1;
  const step = typeof node.props.step === 'number' ? node.props.step : (max - min) / 100;
  const value = typeof node.props.value === 'number' ? node.props.value : min;
  const [live, setLive] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setLive(value), [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const commit = (): void => {
      if (node.handlers.change) ctx.dispatch(node, 'change', { value: Number(el.value) }, true, path);
    };
    el.addEventListener('change', commit);
    return () => el.removeEventListener('change', commit);
  }, [ctx, node, path]);
  return (
    <FieldFrame p={p} id={id}>
      <input
        ref={ref}
        id={id}
        type="range"
        className="wv-range"
        data-wv-gesture="xy"
        min={min}
        max={max}
        step={step}
        value={live}
        disabled={node.props.disabled === true}
        aria-valuetext={node.a11y?.value?.text}
        onChange={(e) => setLive(Number(e.currentTarget.value))}
        onPointerDown={() => ctx.onGestureCapture(true)}
        onPointerUp={() => ctx.onGestureCapture(false)}
        onPointerCancel={() => ctx.onGestureCapture(false)}
      />
    </FieldFrame>
  );
}
