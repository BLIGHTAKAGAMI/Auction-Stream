/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#090C12',
          900: '#101520',
          850: '#141B29',
          800: '#192233',
          700: '#243047',
        },
        gold: {
          300: '#ffe08a',
          400: '#ffd166',
          500: '#f4b740',
          600: '#d9962a',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace'],
      },
      boxShadow: {
        panel: '0 16px 40px -24px rgba(0, 0, 0, 0.85)',
        gold: '0 0 24px -6px rgba(244, 183, 64, 0.45)',
      },
    },
  },
  plugins: [],
};
