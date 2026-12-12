import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { Panel, Toggle, Field } from './AdminUI';
import ImageField from './ImageField';
import useLanguage from '../../i18n/useLanguage';
import { LANGUAGES } from '../../i18n/languages';
import { SCHEMA } from '../../settings/schema';
import { FONT_CHOICES } from '../../settings/theme';
import { PLUGIN_SECTIONS, withPluginSections } from '../../plugins';

// Generic controls for store options (Admin > Appearance). Every field of a group is
// drawn from its type in src/settings/schema.js; labels come from admin.json
// "builder.<section>.<key>" (+ "<key>Hint").

export function ColorField({ label, value, onChange, hint, optional = false, autoLabel }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const shown = /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#ffffff';
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold text-slate-600">{label}</p>
      <div className="flex items-center gap-2">
        <input type="color" value={shown} onChange={(e) => onChange(e.target.value)} aria-label={label} className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-slate-200 bg-white p-1" />
        <input
          value={text}
          placeholder={optional ? autoLabel : ''}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toLowerCase());
            else if (optional && !e.target.value) onChange('');
          }}
          className="input font-mono text-xs"
          aria-label={`${label} (hex)`}
          dir="ltr"
        />
        {optional && value && (
          <button type="button" onClick={() => onChange('')} className="btn-outline btn-sm shrink-0 px-2.5">{autoLabel}</button>
        )}
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

export function RangeField({ label, value, onChange, min, max, step = 1, unit = '', hint }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-slate-600">
        <span>{label}</span>
        <span className="font-mono text-slate-500" dir="ltr">{value}{unit}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--color-primary-500)]" aria-label={label} />
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

export function Segmented({ label, value, options, onChange, hint }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold text-slate-600">{label}</p>
      <div className="grid gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            onClick={() => onChange(option.value)}
            className={`truncate rounded-lg px-2 py-1.5 text-xs font-bold ${value === option.value ? 'bg-white text-primary-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-800'}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

const langName = (code) => LANGUAGES.find((l) => l.code === code)?.name || code;

// [{ label: { en, … }, url, newTab }]
function LinksEditor({ label, hint, value, onChange, max, lang }) {
  const { t } = useLanguage('admin');
  const list = value || [];
  const update = (i, patch) => onChange(list.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  const move = (i, step) => {
    const next = [...list];
    const [item] = next.splice(i, 1);
    next.splice(i + step, 0, item);
    onChange(next);
  };
  return (
    <div>
      <p className="mb-1 text-xs font-bold text-slate-600">{label}</p>
      {hint && <p className="mb-2 text-[11px] text-slate-400">{hint}</p>}
      <ul className="space-y-2">
        {list.map((item, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-slate-200 bg-white p-2">
            <input
              value={item.label?.[lang] || ''}
              onChange={(e) => update(i, { label: { ...item.label, [lang]: e.target.value } })}
              placeholder={`${t('builder.linkLabel')} (${lang.toUpperCase()})`}
              aria-label={`${t('builder.linkLabel')} ${i + 1} (${lang.toUpperCase()})`}
              dir={lang === 'ar' ? 'rtl' : 'ltr'}
              maxLength={60}
              className="input h-9 py-1 text-xs"
            />
            <input
              value={item.url || ''}
              onChange={(e) => update(i, { url: e.target.value })}
              placeholder="/shop · https://…"
              aria-label={`${t('builder.linkUrl')} ${i + 1}`}
              dir="ltr"
              maxLength={500}
              className="input h-9 py-1 font-mono text-xs"
            />
            <div className="flex items-center">
              <button type="button" onClick={() => update(i, { newTab: !item.newTab })} aria-pressed={Boolean(item.newTab)} title={t('builder.newTab')} className={`grid h-8 w-8 place-items-center rounded-lg ${item.newTab ? 'bg-primary-50 text-primary-600' : 'text-slate-400 hover:bg-slate-100'}`}>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /><span className="sr-only">{t('builder.newTab')}</span>
              </button>
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t('appearance.moveUp')}><ArrowUp className="h-3.5 w-3.5" aria-hidden="true" /></button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t('appearance.moveDown')}><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" /></button>
              <button type="button" onClick={() => onChange(list.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600" aria-label={t('builder.removeLink')}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => onChange([...list, { label: {}, url: '/', newTab: false }])} disabled={list.length >= max} className="btn-outline btn-sm mt-2">
        <Plus className="h-4 w-4" aria-hidden="true" /> {t('builder.addLink')}
      </button>
    </div>
  );
}

// [{ id, enabled }] in display order
function SectionsEditor({ label, hint, value, onChange, section }) {
  const { t } = useLanguage('admin');
  // The homepage list also holds the sections of React plugins ("plugin:<name>:<key>")
  const list = section === 'home' ? withPluginSections(value) : value || [];
  const sectionName = (id) => {
    const plugin = PLUGIN_SECTIONS.find((p) => p.id === id);
    return plugin ? plugin.title : t(`builder.${section}.sectionNames.${id}`);
  };
  const move = (i, step) => {
    const next = [...list];
    const [item] = next.splice(i, 1);
    next.splice(i + step, 0, item);
    onChange(next);
  };
  return (
    <div>
      <p className="mb-1 text-xs font-bold text-slate-600">{label}</p>
      {hint && <p className="mb-2 text-[11px] text-slate-400">{hint}</p>}
      <ol className="space-y-1.5">
        {list.map((item, i) => (
          <li key={item.id} className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${item.enabled ? 'border-slate-200 bg-white' : 'border-dashed border-slate-200 bg-slate-50 text-slate-400'}`}>
            <span className="w-5 text-xs font-bold text-slate-400">{i + 1}</span>
            <span className="flex-1 text-sm font-bold">
              {sectionName(item.id)}
              {item.id.startsWith('plugin:') && <span className="ms-2 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-extrabold text-sky-700">{t('builder.pluginSection')}</span>}
            </span>
            <button type="button" onClick={() => onChange(list.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))} aria-pressed={item.enabled} className={`grid h-8 w-8 place-items-center rounded-lg ${item.enabled ? 'text-primary-600 hover:bg-primary-50' : 'text-slate-400 hover:bg-slate-100'}`} title={item.enabled ? t('builder.hideSection') : t('builder.showSection')}>
              {item.enabled ? <Eye className="h-4 w-4" aria-hidden="true" /> : <EyeOff className="h-4 w-4" aria-hidden="true" />}
              <span className="sr-only">{item.enabled ? t('builder.hideSection') : t('builder.showSection')}</span>
            </button>
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t('appearance.moveUp')}><ArrowUp className="h-4 w-4" aria-hidden="true" /></button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={t('appearance.moveDown')}><ArrowDown className="h-4 w-4" aria-hidden="true" /></button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function MultiChips({ label, hint, value, options, onChange }) {
  const list = value || [];
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold text-slate-600">{label}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
        {options.map((option) => {
          const on = list.includes(option);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? list.filter((x) => x !== option) : options.filter((o) => o === option || list.includes(o)))}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold ${on ? 'border-primary-300 bg-primary-50 text-primary-700' : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'}`}
            >
              {langName(option)}
            </button>
          );
        })}
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

export function SettingControl({ section, name, spec, value, onChange, lang }) {
  const { t } = useLanguage('admin');
  const label = t(`builder.${section}.${name}`);
  const hint = t(`builder.${section}.${name}Hint`, { defaultValue: '' }) || undefined;
  const optionLabel = (o) => (spec.options?.every((x) => LANGUAGES.some((l) => l.code === x)) ? langName(o) : t(`builder.options.${o}`, { defaultValue: o }));

  switch (spec.type) {
    case 'color':
      return <ColorField label={label} hint={hint} value={value} onChange={onChange} />;
    case 'colorOpt':
      return <ColorField label={label} hint={hint} value={value} onChange={onChange} optional autoLabel={t('builder.auto')} />;
    case 'bool':
      return <div className="sm:col-span-2"><Toggle checked={Boolean(value)} onChange={onChange} label={label} description={hint} /></div>;
    case 'int':
      return <RangeField label={label} hint={hint} value={Number(value) || 0} min={spec.min} max={spec.max} step={spec.step} unit={spec.unit} onChange={onChange} />;
    case 'oneOf':
      return spec.options.length <= 4
        ? <Segmented label={label} hint={hint} value={value} onChange={onChange} options={spec.options.map((o) => ({ value: o, label: optionLabel(o) }))} />
        : (
          <Field label={label} hint={hint}>
            <select value={value} onChange={(e) => onChange(e.target.value)} className="input">
              {spec.options.map((o) => <option key={o} value={o}>{optionLabel(o)}</option>)}
            </select>
          </Field>
        );
    case 'image':
      return <div className="sm:col-span-2"><ImageField label={label} value={value} onChange={onChange} /></div>;
    case 'font':
      return (
        <Field label={label} hint={hint}>
          <input list="trendjr-fonts" value={value} onChange={(e) => onChange(e.target.value.replace(/[^A-Za-z0-9 ]/g, ''))} className="input" />
        </Field>
      );
    case 'localized': {
      const Tag = spec.multiline ? 'textarea' : 'input';
      return (
        <div className={spec.multiline ? 'sm:col-span-2' : ''}>
          <Field label={`${label} (${lang.toUpperCase()})`} hint={hint}>
            <Tag
              value={value?.[lang] || ''}
              onChange={(e) => onChange({ ...(value || {}), [lang]: e.target.value })}
              maxLength={spec.max}
              rows={spec.multiline ? 3 : undefined}
              dir={lang === 'ar' ? 'rtl' : 'ltr'}
              placeholder={lang !== 'en' && value?.en ? value.en : t('builder.defaultText')}
              className="input"
            />
          </Field>
        </div>
      );
    }
    case 'links':
      return <div className="sm:col-span-2"><LinksEditor label={label} hint={hint} value={value} onChange={onChange} max={spec.max} lang={lang} /></div>;
    case 'sections':
      return <div className="sm:col-span-2"><SectionsEditor label={label} hint={hint} value={value} onChange={onChange} section={section} /></div>;
    case 'secret':
      // The server sends "••••••" for a saved secret and keeps it while that is sent back
      return (
        <Field label={label} hint={hint}>
          <input
            type="password"
            value={value || ''}
            onFocus={(e) => { if (/^•+$/.test(e.target.value)) e.target.select(); }}
            onChange={(e) => onChange(e.target.value.trim())}
            autoComplete="new-password"
            spellCheck={false}
            maxLength={200}
            dir="ltr"
            className="input font-mono"
          />
        </Field>
      );
    case 'multi':
      return <div className="sm:col-span-2"><MultiChips label={label} hint={hint} value={value} options={spec.options} onChange={onChange} /></div>;
    default: {
      const type = spec.type === 'email' ? 'email' : spec.type === 'url' ? 'url' : 'text';
      return (
        <Field label={label} hint={hint}>
          <input type={type} value={value || ''} onChange={(e) => onChange(e.target.value)} maxLength={spec.max || 500} dir={type === 'text' ? undefined : 'ltr'} className="input" placeholder={spec.type === 'url' ? 'https://…' : undefined} />
        </Field>
      );
    }
  }
}

// One panel of fields: group = { key, section, fields }
export function SettingsGroup({ group, value, onChange, lang }) {
  const { t } = useLanguage('admin');
  const specs = SCHEMA[group.section];
  return (
    <Panel
      title={t(`builder.groups.${group.key}`)}
      description={t(`builder.groups.${group.key}Text`, { defaultValue: '' }) || undefined}
      bodyClassName="grid gap-4 p-5 sm:grid-cols-2"
    >
      {group.fields.map((name) => (
        <SettingControl
          key={name}
          section={group.section}
          name={name}
          spec={specs[name]}
          value={value?.[name]}
          lang={lang}
          onChange={(next) => onChange({ [name]: next })}
        />
      ))}
      {group.fields.some((name) => specs[name].type === 'font') && (
        <datalist id="trendjr-fonts">{FONT_CHOICES.map((font) => <option key={font} value={font} />)}</datalist>
      )}
    </Panel>
  );
}
