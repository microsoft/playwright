/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Safari does not expose the operating system language as is, it uses a reduced list of languages instead.
// The key is that list, the value is the locales that are reduced to it. Measured on macOS 27.2.1 with
// +[NSLocale minimizedLanguagesFromLanguages:], which is what Safari calls.
// A locale that is not listed uses its closest listed parent, see safariLanguages().
const reducedLanguages: Record<string, string> = {
  'ar': 'ar',
  'az-AZ,az,en-US,en': 'az',
  'az-Cyrl,en-US,en': 'az-Cyrl',
  'bg-BG,bg,en-US,en': 'bg',
  'bs-BA,bs,en-US,en': 'bs',
  'bs-Cyrl,en-US,en': 'bs-Cyrl',
  'ca-ES,ca': 'ca',
  'cs-CZ,cs': 'cs',
  'da-DK,da': 'da',
  'de-DE,de': 'de',
  'el-GR,el': 'el',
  'en-AU,en': 'en-AU en-CC en-CK en-CX en-NF en-NR en-NU en-PG en-WS',
  'en-CA,en': 'en-CA',
  'en-GB,en': 'en-150 en-AG en-AI en-AL en-AT en-BB en-BD en-BE en-BG en-BM en-BN en-BS en-BW en-BZ en-CH en-CY en-CZ en-DE en-DG en-DK en-DM en-EE en-ES en-FI en-FJ en-FK en-FR en-GB en-GD en-GE en-GG en-GH en-GI en-GM en-GR en-GY en-HK en-HU en-IE en-IM en-IO en-IT en-JE en-JM en-KE en-KI en-KN en-KY en-LC en-LS en-LT en-LV en-MO en-MS en-MT en-MU en-MV en-MW en-MY en-NA en-NG en-NL en-NO en-PK en-PL en-PN en-PT en-RO en-RU en-SB en-SC en-SD en-SE en-SH en-SI en-SK en-SL en-SS en-SZ en-TC en-TO en-TT en-TV en-TZ en-UA en-UG en-VC en-VG en-VU en-ZA en-ZM en-ZW',
  'en-GB,en-US,en': 'en-001 en-AR en-BR en-CM en-CV en-ER en-FM en-GS en-ID en-IL en-LR en-MG en-MM en-PW en-RW en-SX en-TH en-TK',
  'en-IN,en': 'en-IN hi-Latn',
  'en-NZ,en-AU,en': 'en-NZ',
  'en-SG,en-GB,en': 'en-SG',
  'en-US,en': 'acf ain ber bgc bho bla blo bua cho cic com cr crj crk crl crm cst csw doi en ff-Adlm fla gcf hch hmn ie inh isc kgp kio kk-Arab kok-Latn kxv lij lmo lut mai mic mid mus nez nnp nv osa pcm pms pqm prg raj rej rhg shn shp sjd sje sju srs su szl tok tyv vai-Latn vec vmw xnr yrl za',
  'es-419,es': 'es-419 es-AG es-AR es-BB es-BM es-BO es-BQ es-BR es-BS es-BZ es-CA es-CL es-CO es-CR es-CU es-CW es-DM es-DO es-EC es-GD es-GT es-GY es-HN es-HT es-KN es-KY es-LC es-NI es-PA es-PE es-PR es-PY es-SV es-TC es-TT es-UY es-VC es-VE es-VG es-VI',
  'es-ES,es': 'es',
  'es-MX,es-419,es': 'es-MX',
  'es-US,es-419,es': 'es-US',
  'et-EE,et,en-US,en': 'et',
  'fi-FI,fi': 'fi',
  'fo-FO,fo,en-US,en': 'fo',
  'fr-CA,fr': 'fr-CA',
  'fr-FR,fr': 'fr',
  'gu-IN,gu,en-US,en': 'gu',
  'he-IL,he': 'he',
  'hi-IN,hi': 'hi',
  'hr-HR,hr': 'hr',
  'hu-HU,hu': 'hu',
  'id-ID,id': 'id',
  'is-IS,is,en-US,en': 'is',
  'it-IT,it': 'it',
  'ja': 'ja',
  'kn-IN,kn,en-US,en': 'kn',
  'ko-KR,ko': 'ko',
  'ks-Deva,en-US,en': 'ks-Deva',
  'lv-LV,lv,en-US,en': 'lv',
  'ml-IN,ml,en-US,en': 'ml',
  'mni-Mtei,en-US,en': 'mni-Mtei',
  'mr-IN,mr,en-US,en': 'mr',
  'ms-Arab,en-US,en': 'ms-Arab',
  'ms-MY,ms': 'ms',
  'nb-NO,nb': 'nb no',
  'nl-NL,nl': 'nl',
  'nn-NO,nn,nb-NO,nb': 'nn',
  'pa-Arab,en-US,en': 'pa-Arab',
  'pl-PL,pl': 'pl',
  'pt-BR,pt': 'pt',
  'pt-PT,pt': 'pt-AO pt-CH pt-CV pt-FR pt-GQ pt-GW pt-LU pt-MO pt-MZ pt-PT pt-ST pt-TL',
  'ro-RO,ro': 'ro',
  'ru': 'ru',
  'sat-Deva,en-US,en': 'sat-Deva',
  'sd-Deva,en-US,en': 'sd-Deva',
  'sk-SK,sk': 'sk',
  'sl-SI,sl': 'sl',
  'sr-Latn,en-US,en': 'sr-Latn',
  'sr-RS,sr,en-US,en': 'sr',
  'sv-SE,sv': 'sv',
  'ta-IN,ta,en-US,en': 'ta',
  'te-IN,te,en-US,en': 'te',
  'th-TH,th': 'th',
  'tr-TR,tr': 'tr',
  'uk-UA,uk': 'uk',
  'uz-Arab,en-US,en': 'uz-Arab',
  'uz-Cyrl,en-US,en': 'uz-Cyrl',
  'vi-VN,vi': 'vi',
  'zh-CN,zh-Hans': 'yue-Hans zh zh-Hans-HK zh-Hans-MO',
  'zh-HK,zh-Hant': 'yue zh-HK',
  'zh-MO,zh-HK,zh-Hant': 'zh-MO',
  'zh-SG,zh-CN,zh-Hans': 'zh-SG',
  'zh-TW,zh-Hant': 'zh-Hant zh-TW',
};

const localeToLanguages = new Map<string, string[]>();
for (const [languages, locales] of Object.entries(reducedLanguages)) {
  for (const locale of locales.split(' '))
    localeToLanguages.set(locale, languages.split(','));
}

function safariLanguages(locale: string): string[] | undefined {
  let parsed: Intl.Locale;
  try {
    parsed = new Intl.Locale(locale.replace(/_/g, '-'));
  } catch {
    return undefined;
  }
  const { language, script, region } = parsed;
  const candidates = [
    script && region ? `${language}-${script}-${region}` : undefined,
    region ? `${language}-${region}` : undefined,
    script ? `${language}-${script}` : undefined,
    language,
  ];
  for (const candidate of candidates) {
    const languages = candidate && localeToLanguages.get(candidate);
    if (languages)
      return languages;
  }
  return [language, 'en-US', 'en'];
}

// Returns the values that Safari uses when the operating system language is `locale`.
export function languageOverrides(locale: string): { languages: string[], acceptLanguage?: string } {
  const languages = safariLanguages(locale);
  if (!languages)
    return { languages: [locale] };
  return {
    // Safari exposes only the first language to the page.
    languages: [languages[0]],
    acceptLanguage: languages.map((language, index) => index ? `${language};q=0.${10 - index}` : language).join(','),
  };
}
