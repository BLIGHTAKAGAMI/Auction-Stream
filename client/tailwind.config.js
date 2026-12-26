/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#070b14',
          900: '#0b1220',
          850: '#101a2d',
          800: '#14213a',
          700: '#1d2f4f',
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
        panel: '0 18px 48px -22px rgba(0, 0, 0, 0.85)',
        gold: '0 0 28px -6px rgba(244, 183, 64, 0.55)',
      },
    },
  },
  plugins: [],
};
