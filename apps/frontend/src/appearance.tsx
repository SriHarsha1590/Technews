import { useState } from 'react';

const THEMES = ['system', 'light', 'dark'] as const;
type Theme = typeof THEMES[number];
const KEY = 'technews:theme';

const readTheme = (): Theme => {
  const stored = localStorage.getItem(KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
};

export function applyAppearance() {
  document.documentElement.dataset.theme = readTheme();
}

export function AppearanceSettings() {
  const [theme, setTheme] = useState(readTheme);
  return <section className="settings-section" aria-labelledby="appearance-title">
    <h3 id="appearance-title">Appearance</h3>
    <p className="hint">Applies to this device.</p>
    <label className="field-label" htmlFor="appearance-theme">Color theme</label>
    <select id="appearance-theme" value={theme} onChange={(event) => {
      const next = event.target.value as Theme;
      localStorage.setItem(KEY, next);
      setTheme(next);
      applyAppearance();
    }}>{THEMES.map((name) => <option key={name} value={name}>{name[0].toUpperCase() + name.slice(1)}</option>)}</select>
  </section>;
}
