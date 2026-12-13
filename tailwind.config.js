/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './public/**/*.html',
    './public/js/**/*.js'
  ],
  theme: {
    extend: {
      colors: {
        'surface-container-high': '#eae6f1',
        'surface-dim': '#dcd8e4',
        'error-container': '#f97386',
        'on-error-container': '#6e0523',
        'on-secondary-container': '#515064',
        'outline-variant': '#b3b0bc',
        'on-primary': '#fbf7ff',
        'tertiary-fixed-dim': '#efc4ee',
        'on-tertiary-container': '#654568',
        'on-secondary': '#fbf7ff',
        'primary': '#3730A3',
        'on-surface-variant': '#5f5e68',
        'surface-container': '#f0ecf6',
        'tertiary': '#755478',
        'surface-container-low': '#f6f2fa',
        'surface-bright': '#fcf8fe',
        'on-secondary-fixed': '#3e3d51',
        'secondary-dim': '#525166',
        'tertiary-dim': '#69486b',
        'secondary-fixed-dim': '#d5d2eb',
        'on-tertiary-fixed-variant': '#704e72',
        'on-tertiary-fixed': '#513254',
        'on-primary-container': '#353362',
        'inverse-surface': '#0e0e12',
        'error-dim': '#6b0221',
        'on-primary-fixed': '#1f1d4b',
        'on-background': '#32313b',
        'inverse-on-surface': '#9e9ca2',
        'tertiary-container': '#fdd2fd',
        'secondary-container': '#e3e0f9',
        'primary-fixed-dim': '#aba9df',
        'on-secondary-fixed-variant': '#5b596e',
        'surface-container-lowest': '#ffffff',
        'primary-fixed': '#b9b6ee',
        'secondary-fixed': '#e3e0f9',
        'surface-container-highest': '#e4e1ed',
        'surface': '#fcf8fe',
        'primary-dim': '#312E81',
        'on-primary-fixed-variant': '#3e3c6b',
        'outline': '#7b7984',
        'surface-tint': '#5b5a8b',
        'error': '#a8364b',
        'secondary': '#5e5d72',
        'on-tertiary': '#fff7fa',
        'primary-container': '#b9b6ee',
        'on-error': '#fff7f7',
        'background': '#fcf8fe',
        'on-surface': '#32313b',
        'tertiary-fixed': '#fdd2fd',
        'inverse-primary': '#b9b6ee',
        'surface-variant': '#e4e1ed'
      },
      fontFamily: {
        headline: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        body: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        label: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace']
      }
    }
  },
  plugins: [
    require('@tailwindcss/forms')
  ]
};
