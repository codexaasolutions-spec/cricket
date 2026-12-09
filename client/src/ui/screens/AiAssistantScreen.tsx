/* Port of AiAssistantScreen.kt: boundary zones, sensitivity and an honest description of what it can and cannot do. */
import { useState } from 'react';
import { useT } from '../../i18n';
import { useServices } from '../services';
import { useObservable } from '../hooks';
import { Pc, ScreenScaffold, SectionLabel, Slider, SwitchRow } from '../components/common';
import { formatZones, parseZones, type Zone } from '../../core/ai/detector';

const ZONE_COLORS = [Pc.Signal, Pc.Four, Pc.Six, Pc.Wicket];

export function AiAssistantScreen() {
  const t = useT();
  const s = useServices();
  const prefs = useObservable(s.settings.app);
  const [zones, setZones] = useState<Zone[]>(() => parseZones(prefs.aiZones));
  const save = (z: Zone[]) => { setZones(z); s.settings.updateApp((a) => ({ ...a, aiZones: formatZones(z) })); };
  return (
    <ScreenScaffold title={t('ai_assistant')}>
      <p className="py-2 text-muted">{t('ai_what_it_does')}</p>
      <p className="text-[14px] text-signal">{t('ai_limits')}</p>
      <SwitchRow label={t('ai_enable')} value={prefs.aiEnabled} onChange={(v) => s.settings.updateApp((a) => ({ ...a, aiEnabled: v }))} />
      <Slider label={t('ai_min_confidence', Math.trunc(prefs.aiMinConfidence * 100))} display="" value={prefs.aiMinConfidence} min={0.4} max={0.95} step={0.01}
        onChange={(v) => s.settings.updateApp((a) => ({ ...a, aiMinConfidence: v }))} />
      <p className="text-[14px] text-muted">{t('ai_confidence_hint')}</p>

      <SectionLabel>{t('ai_zones')}</SectionLabel>
      <p className="text-[14px] text-muted">{t('ai_zones_hint')}</p>
      <div className="relative my-2 aspect-video w-full overflow-hidden rounded bg-[#2E6B33]">
        {zones.map((z, i) => {
          const c = ZONE_COLORS[i % 4];
          return <div key={i} className="absolute border-[3px]" style={{
            left: `${z.left * 100}%`, top: `${z.top * 100}%`, width: `${(z.right - z.left) * 100}%`, height: `${(z.bottom - z.top) * 100}%`,
            borderColor: c, background: `color-mix(in srgb, ${c} 25%, transparent)`,
          }}><span className="absolute start-1 top-0.5 text-[12px] font-bold text-white">{i + 1}</span></div>;
        })}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button className="btn btn-outline" onClick={() => save([{ left: 0.88, top: 0.05, right: 1, bottom: 0.95 }, { left: 0, top: 0.05, right: 0.12, bottom: 0.95 }])}>{t('ai_preset_sides')}</button>
        <button className="btn btn-outline" onClick={() => save([{ left: 0, top: 0, right: 1, bottom: 0.15 }])}>{t('ai_preset_top')}</button>
        <button className="btn btn-outline" disabled={zones.length >= 4} onClick={() => save([...zones, { left: 0.4, top: 0.1, right: 0.6, bottom: 0.3 }])} aria-label="Add zone">+</button>
      </div>
      {zones.map((z, i) => {
        const upd = (nz: Zone) => { if (nz.left < nz.right - 0.02 && nz.top < nz.bottom - 0.02) save(zones.map((o, j) => (j === i ? nz : o))); };
        return (
          <div key={i} className="py-1.5">
            <div className="flex items-center">
              <span className="flex-1">{t('ai_zone_n', i + 1)}</span>
              <button className="btn btn-text !text-wicket" onClick={() => save(zones.filter((_, j) => j !== i))}>{t('delete')}</button>
            </div>
            <Slider label={t('left')} display={z.left.toFixed(2)} value={z.left} min={0} max={1} step={0.01} onChange={(v) => upd({ ...z, left: v })} />
            <Slider label={t('right')} display={z.right.toFixed(2)} value={z.right} min={0} max={1} step={0.01} onChange={(v) => upd({ ...z, right: v })} />
            <Slider label={t('top')} display={z.top.toFixed(2)} value={z.top} min={0} max={1} step={0.01} onChange={(v) => upd({ ...z, top: v })} />
            <Slider label={t('bottom')} display={z.bottom.toFixed(2)} value={z.bottom} min={0} max={1} step={0.01} onChange={(v) => upd({ ...z, bottom: v })} />
          </div>
        );
      })}
      <SectionLabel>{t('ai_how_to_test')}</SectionLabel>
      <p className="pb-6 text-[14px] text-muted">{t('ai_how_to_test_text')}</p>
    </ScreenScaffold>
  );
}
