/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        wise: {
          lime: '#9FE870',
          'lime-hover': '#8BE055',
          'lime-soft': '#EAFAD9',
          forest: '#163300',
          'forest-hover': '#214A02',
          'forest-soft': '#244C05',
          canvas: '#F4F6F1',
          surface: '#FFFFFF',
          border: '#DCE1D7',
          ink: '#0E0F0C',
          muted: '#4A5246',
          danger: '#C81E2B',
          'danger-soft': '#FDECEC',
          warning: '#9A5B00',
          'warning-soft': '#FEF5D9',
        },
      },
    },
  },
  plugins: [],
};
