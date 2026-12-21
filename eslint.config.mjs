// ESLint flat config (audit fix, Dec 21, 2026): the repo had no ESLint
// config at all, so `npm run lint` failed before linting anything.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

const config = [
  {
    ignores: [".next/**", "node_modules/**", "qa-evidence-premium/**"],
  },
  ...nextCoreWebVitals,
];

export default config;
