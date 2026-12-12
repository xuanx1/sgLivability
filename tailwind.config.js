/** @type {import('tailwindcss').Config} */
const c = (v) => `hsl(var(--${v}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        paper: { DEFAULT: c('paper'), deep: c('paper-deep') },
        ink: { DEFAULT: c('ink'), soft: c('ink-soft'), faint: c('ink-faint') },
        rule: c('rule'),
        brand: c('accent'),
        card: c('card'),
        air: c('air'),
        mobility: c('mobility'),
        housing: c('housing'),
        cuisine: c('cuisine'),
        everyday: c('everyday'),
      },
      fontFamily: {
        display: ['"Instrument Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      borderRadius: { DEFAULT: '.2rem' },
      keyframes: {
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        'dialog-in': { from: { opacity: 0, transform: 'translate(-50%, -48%) scale(.98)' }, to: { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' } },
        'tip-in': { from: { opacity: 0, transform: 'translateY(2px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
      },
      animation: {
        'fade-in': 'fade-in 180ms ease-out',
        'dialog-in': 'dialog-in 220ms cubic-bezier(.2,.8,.2,1)',
        'tip-in': 'tip-in 140ms ease-out',
      },
    },
  },
  plugins: [],
};
