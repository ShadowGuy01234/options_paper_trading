/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace']
      },
      colors: {
        canvas: '#0B0D10',
        surface: '#12151B',
        elevated: '#191E26',
        hairline: '#1E242E',
        ink: {
          primary: '#EAECEF',
          secondary: '#949BA6',
          muted: '#5F6773'
        },
        cobalt: '#3B82F6',
        bull: {
          DEFAULT: '#16A34A',
          text: '#22C55E'
        },
        bear: {
          DEFAULT: '#DC2626',
          text: '#EF4444'
        },
        amber: {
          DEFAULT: '#D97706',
          text: '#F59E0B'
        }
      }
    }
  },
  plugins: []
};
