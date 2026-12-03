/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace']
      },
      colors: {
        canvas: 'rgb(var(--bg-canvas) / <alpha-value>)',
        surface: 'rgb(var(--bg-surface) / <alpha-value>)',
        elevated: 'rgb(var(--bg-elevated) / <alpha-value>)',
        hairline: 'rgb(var(--border-hairline) / <alpha-value>)',
        ink: {
          primary: 'rgb(var(--text-primary) / <alpha-value>)',
          secondary: 'rgb(var(--text-secondary) / <alpha-value>)',
          muted: 'rgb(var(--text-muted) / <alpha-value>)'
        },
        cobalt: 'rgb(var(--accent-primary) / <alpha-value>)',
        bull: {
          DEFAULT: 'rgb(var(--color-bull) / <alpha-value>)',
          text: 'rgb(var(--color-bull-text) / <alpha-value>)'
        },
        bear: {
          DEFAULT: 'rgb(var(--color-bear) / <alpha-value>)',
          text: 'rgb(var(--color-bear-text) / <alpha-value>)'
        },
        amber: {
          DEFAULT: 'rgb(var(--color-amber) / <alpha-value>)',
          text: 'rgb(var(--color-amber-text) / <alpha-value>)'
        }
      }
    }
  },
  plugins: []
};
