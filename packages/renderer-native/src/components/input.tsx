/** Input components on React Native. */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Switch, Text, TextInput, View, type AccessibilityActionEvent, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { formatNumber, t, textStyle as wvTextStyle } from '@webster/runtime';
import { Icon, renderChildren, type NodeProps } from '../render.js';
import { textStyle } from '../styles.js';
import { ts } from './content.js';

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
      <View testID={path} style={{ rowGap: gap }}>
        {renderChildren(node, ctx, path, 'column')}
      </View>
    </FormContext.Provider>
  );
}

function Field({ p, children }: { p: NodeProps; children: ReactNode }): ReactNode {
  const { node, ctx } = p;
  const error = typeof node.props.error === 'string' ? node.props.error : undefined;
  const helper = typeof node.props.helper === 'string' ? node.props.helper : undefined;
  return (
    <View testID={p.path} style={{ rowGap: 6, alignSelf: 'stretch' }}>
      <Text allowFontScaling={false} accessible={false} style={ts(p, 'Text', 'label', {})}>
        {String(node.props.label ?? '')}
        {node.props.required === true ? ' *' : ''}
      </Text>
      {children}
      {error ? (
        <Text allowFontScaling={false} accessibilityLiveRegion="assertive" accessibilityRole="alert" style={{ ...ts(p, 'Text', 'caption', {}), color: ctx.theme.color('danger') }}>
          {error}
        </Text>
      ) : helper ? (
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'caption', {}), color: ctx.theme.color('muted') }}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}

const KEYBOARD: Record<string, 'default' | 'email-address' | 'phone-pad' | 'url' | 'decimal-pad' | 'web-search'> = {
  text: 'default',
  email: 'email-address',
  tel: 'phone-pad',
  url: 'url',
  number: 'decimal-pad',
  search: 'web-search',
};

function TextBox({ p, multiline }: { p: NodeProps; multiline: boolean }): ReactNode {
  const { node, ctx, path } = p;
  const value = typeof node.props.value === 'string' ? node.props.value : '';
  // Local text keeps the native field authoritative while typing (no caret jumps, IME-safe); runtime value wins on change.
  const [text, setText] = useState(value);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value);
    }
  }, [value]);
  const form = useContext(FormContext);
  const error = typeof node.props.error === 'string';
  const label = String(node.props.label ?? '');
  const base = textStyle(wvTextStyle('Text', {}, ctx.theme, ctx.appearance), ctx.scopeFont);
  return (
    <Field p={p}>
      <TextInput
        testID={`${path}:input`}
        accessibilityLabel={label}
        accessibilityHint={typeof node.props.helper === 'string' ? node.props.helper : undefined}
        accessibilityState={{ disabled: node.props.disabled === true }}
        allowFontScaling={false}
        editable={node.props.disabled !== true}
        multiline={multiline}
        numberOfLines={multiline ? (typeof node.props.rows === 'number' ? node.props.rows : 3) : 1}
        keyboardType={multiline ? 'default' : KEYBOARD[String(node.props.kind ?? 'text')] ?? 'default'}
        placeholder={typeof node.props.placeholder === 'string' ? node.props.placeholder : undefined}
        placeholderTextColor={ctx.theme.color('muted')}
        maxLength={typeof node.props.maxLength === 'number' ? node.props.maxLength : undefined}
        value={text}
        onChangeText={(v: string) => {
          setText(v);
          last.current = v;
          if (node.handlers.change) ctx.dispatch(node, 'change', { value: v }, true, path);
        }}
        onFocus={() => node.handlers.focus && ctx.dispatch(node, 'focus', {}, true, path)}
        onBlur={() => node.handlers.blur && ctx.dispatch(node, 'blur', {}, true, path)}
        {...(!multiline
          ? {
              onSubmitEditing: () => {
                if (node.handlers.submit) ctx.dispatch(node, 'submit', { value: text }, true, path);
                form?.submit();
              },
              returnKeyType: form ? ('send' as const) : ('done' as const),
            }
          : {})}
        style={{ ...base, minHeight: multiline ? 88 : 44, borderWidth: 1, borderColor: error ? ctx.theme.color('danger') : ctx.theme.color('outline'), borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: ctx.theme.color('surface'), color: ctx.theme.color('onSurface'), textAlignVertical: multiline ? 'top' : 'center' }}
      />
    </Field>
  );
}

export function TextField(p: NodeProps): ReactNode {
  return <TextBox p={p} multiline={false} />;
}
export function TextArea(p: NodeProps): ReactNode {
  return <TextBox p={p} multiline />;
}

export function Toggle(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const on = node.props.value === true;
  const label = String(node.props.label ?? '');
  return (
    <View testID={path} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, columnGap: 12 }}>
      <Text allowFontScaling={false} accessible={false} style={ts(p, 'Text', 'body', {})}>
        {label}
      </Text>
      <Switch
        testID={`${path}:switch`}
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: on, disabled: node.props.disabled === true }}
        disabled={node.props.disabled === true}
        value={on}
        trackColor={{ true: ctx.theme.color('primary'), false: ctx.theme.color('outline') }}
        onValueChange={(v: boolean) => node.handlers.change && ctx.dispatch(node, 'change', { value: v }, true, path)}
      />
    </View>
  );
}

export function Checkbox(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const on = node.props.value === true;
  const label = String(node.props.label ?? '');
  return (
    <Pressable
      testID={path}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled: node.props.disabled === true }}
      disabled={node.props.disabled === true}
      onPress={() => node.handlers.change && ctx.dispatch(node, 'change', { value: !on }, true, path)}
      style={{ flexDirection: 'row', alignItems: 'center', columnGap: 12, minHeight: 44 }}
    >
      <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: on ? ctx.theme.color('primary') : ctx.theme.color('outline'), backgroundColor: on ? ctx.theme.color('primary') : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
        {on ? <Icon name="check" size={16} color={ctx.theme.color('onPrimary')} /> : null}
      </View>
      <Text allowFontScaling={false} style={ts(p, 'Text', 'body', {})}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Action-sheet style picker inside the canvas (components.md Select: ios/android note). */
export function Select(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const opts = node.children.filter((c) => c.type === 'Option');
  const value = typeof node.props.value === 'string' ? node.props.value : null;
  const current = opts.find((o) => o.props.value === value);
  const label = String(node.props.label ?? '');
  const placeholder = typeof node.props.placeholder === 'string' ? node.props.placeholder : t('selectPlaceholder', ctx.uiLang);
  const open = (): void => {
    const close = (): void => ctx.setOverlay(path, null);
    ctx.setOverlay(
      path,
      <View testID={`${path}:picker`} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'flex-end' }}>
        <Pressable accessible={false} onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: ctx.theme.color('overlay') }} />
        <View accessibilityViewIsModal accessibilityRole="menu" accessibilityLabel={label} style={{ backgroundColor: ctx.theme.color('surfaceRaised'), padding: 12, borderTopLeftRadius: 16, borderTopRightRadius: 16 }}>
          {opts.map((o) => (
            <Pressable
              key={o.key}
              testID={`${path}:opt:${String(o.props.value)}`}
              accessibilityRole="menuitem"
              accessibilityLabel={String(o.props.label ?? '')}
              accessibilityState={{ selected: o.props.value === value, disabled: o.props.disabled === true }}
              disabled={o.props.disabled === true}
              onPress={() => {
                close();
                if (node.handlers.change) ctx.dispatch(node, 'change', { value: String(o.props.value ?? '') }, true, path);
              }}
              style={{ minHeight: 48, justifyContent: 'center' }}
            >
              <Text allowFontScaling={false} style={ts(p, 'Text', 'body', {})}>
                {String(o.props.label ?? '')}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>,
    );
  };
  return (
    <Field p={p}>
      <Pressable testID={`${path}:button`} accessibilityRole="combobox" accessibilityLabel={label} accessibilityValue={{ text: current ? String(current.props.label ?? '') : placeholder }} accessibilityState={{ disabled: node.props.disabled === true }} disabled={node.props.disabled === true} onPress={open} style={{ minHeight: 44, borderWidth: 1, borderColor: ctx.theme.color('outline'), borderRadius: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text allowFontScaling={false} style={{ ...ts(p, 'Text', 'body', {}), color: current ? ctx.theme.color('onSurface') : ctx.theme.color('muted') }}>
          {current ? String(current.props.label ?? '') : placeholder}
        </Text>
        <Icon name="chevron-down" size={18} color={ctx.theme.color('muted')} />
      </Pressable>
    </Field>
  );
}

export function Option(p: NodeProps): ReactNode {
  return <View testID={p.path} accessible={false} />;
}

/** Slider: adjustable with increment/decrement actions; drag captures both axes (viewport.md V-7.2). */
export function Slider(p: NodeProps): ReactNode {
  const { node, ctx, path } = p;
  const min = typeof node.props.min === 'number' ? node.props.min : 0;
  const max = typeof node.props.max === 'number' ? node.props.max : 1;
  const step = typeof node.props.step === 'number' && node.props.step > 0 ? node.props.step : (max - min) / 100;
  const value = typeof node.props.value === 'number' ? node.props.value : min;
  const [live, setLive] = useState(value);
  const width = useRef(1);
  useEffect(() => setLive(value), [value]);
  const clampStep = (v: number): number => {
    const c = Math.min(max, Math.max(min, v));
    return Math.round((c - min) / step) * step + min;
  };
  const commit = (v: number): void => {
    if (node.handlers.change) ctx.dispatch(node, 'change', { value: v }, true, path);
  };
  const fromX = (e: GestureResponderEvent): number => clampStep(min + (Math.max(0, Math.min(width.current, e.nativeEvent.locationX)) / width.current) * (max - min));
  const pct = max > min ? (live - min) / (max - min) : 0;
  const label = String(node.props.label ?? '');
  return (
    <Field p={p}>
      <View
        testID={`${path}:track`}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: live, text: formatNumber(live, 'decimal', 'KRW', ctx.formatLang) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e: AccessibilityActionEvent) => {
          const v = clampStep(live + (e.nativeEvent.actionName === 'increment' ? step : -step));
          setLive(v);
          commit(v);
        }}
        onLayout={(e: LayoutChangeEvent) => (width.current = Math.max(1, e.nativeEvent.layout.width))}
        onStartShouldSetResponder={() => node.props.disabled !== true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e: GestureResponderEvent) => {
          ctx.onGestureCapture(true);
          setLive(fromX(e));
        }}
        onResponderMove={(e: GestureResponderEvent) => setLive(fromX(e))}
        onResponderRelease={(e: GestureResponderEvent) => {
          ctx.onGestureCapture(false);
          const v = fromX(e);
          setLive(v);
          commit(v);
        }}
        onResponderTerminate={() => ctx.onGestureCapture(false)}
        style={{ height: 44, justifyContent: 'center' }}
      >
        <View style={{ height: 4, borderRadius: 2, backgroundColor: ctx.theme.color('outline') }}>
          <View style={{ width: `${pct * 100}%`, height: 4, borderRadius: 2, backgroundColor: ctx.theme.color('primary') }} />
        </View>
        <View style={{ position: 'absolute', left: `${pct * 100}%`, marginLeft: -12, width: 24, height: 24, borderRadius: 12, backgroundColor: ctx.theme.color('primary') }} />
      </View>
    </Field>
  );
}
