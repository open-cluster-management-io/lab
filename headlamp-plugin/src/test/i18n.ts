import { createInstance } from 'i18next';
import en from '../../locales/en/translation.json?raw';
import ja from '../../locales/ja/translation.json?raw';

/** Supplies the plugin catalog in component tests that mock Headlamp's API. */
export const i18n = createInstance();
void i18n.init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: JSON.parse(en) }, ja: { translation: JSON.parse(ja) } },
  initImmediate: false,
  interpolation: { escapeValue: false },
});
