// ESLint para los add-ins de MyGeotab (_build_*). Corre solo en VS Code (extensión ESLint) o con `npx eslint _build_*`.
// Los add-ins con piezas (X.parte.js + logica/datos/ui/historico) se arman con herramientas/construir_addin*.py en X.js:
//   - en las piezas no se revisan nombres sin definir ni sin usar (se definen o se usan en otra pieza);
//   - en el X.js armado sí, porque ahí está todo junto. Ese archivo no se edita: el error se corrige en la pieza.
import fs from 'node:fs';
import path from 'node:path';
import js from '@eslint/js';
import globals from 'globals';

const armados = fs.readdirSync('.').filter(d => d.startsWith('_build_'))
  .flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.parte.js'))
    .map(f => `${d}/${f.replace('.parte.js', '.js')}`));
const piezas = ['_build_regeneracion_comun/*.js', '_build_*/*.parte.js', '_build_*/logica*.js', '_build_*/datos.js',
  '_build_*/historico.js'];

export default [
  { ignores: ['node_modules/**', '**/vozDora.js', '_build_reportes/pruebas/**'] },
  {
    files: ['_build_*/**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022, sourceType: 'script',
      globals: { ...globals.browser, geotab: 'writable', Chart: 'readonly', XLSX: 'readonly', html2canvas: 'readonly',
        module: 'readonly' },  // Chart/XLSX/html2canvas: CDN; module: varados se prueba también en node
    },
    rules: {
      ...js.configs.recommended.rules,
      // estilo o sin efecto: aviso amarillo, no error
      ...Object.fromEntries(['no-empty', 'no-useless-assignment', 'no-useless-escape', 'no-irregular-whitespace',
        'no-redeclare'].map(r => [r, 'warn'])),
      'no-unused-vars': ['warn', { args: 'none' }],
    },
  },
  { files: piezas, languageOptions: { parserOptions: { ecmaFeatures: { globalReturn: true } } }, rules: { 'no-undef': 'off', 'no-unused-vars': 'off', 'no-redeclare': 'off' } },
  { files: armados, rules: { 'no-unused-vars': 'off' } },
];
