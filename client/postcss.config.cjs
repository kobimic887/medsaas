const fs = require('node:fs');
const path = require('node:path');

// Everything that can put a class on an element of this app: its own source and the
// two libraries that render their own markup. No class name is assembled from parts
// (`btn-${x}`), so each one appears whole here. Keep it that way for Bootstrap classes.
const CLASS_SOURCES = [
  'index.html',
  'src',
  'node_modules/@material-tailwind/react/components',
  'node_modules/@material-tailwind/react/theme',
  'node_modules/apexcharts/dist/apexcharts.common.js',
];

function classWords() {
  const words = new Set();
  const visit = (file) => {
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name));
    } else if (/\.(?:html|jsx?|tsx?)$/.test(file)) {
      for (const [word] of fs.readFileSync(file, 'utf8').matchAll(/[A-Za-z_][\w-]*/g)) words.add(word);
    }
  };
  for (const source of CLASS_SOURCES) visit(path.join(__dirname, source));
  return words;
}

// Bootstrap was over half of the render-blocking stylesheet, nearly all of it unused.
// Drop only selectors naming a class whose word appears nowhere in the sources above.
// Element selectors, custom properties, keyframes and rule order stay as published.
const dropUnusedBootstrap = {
  postcssPlugin: 'drop-unused-bootstrap',
  Once(root) {
    if (!/[\\/]bootstrap[\\/]dist[\\/]css[\\/]/.test(root.source?.input?.file || '')) return;
    const words = classWords();
    const matchable = (selector) => {
      // A class inside :not() is one the element must lack, so it proves nothing.
      const required = selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');
      return [...required.matchAll(/\.([A-Za-z_][\w-]*)/g)].every(([, name]) => words.has(name));
    };
    root.walkRules((rule) => {
      if (rule.parent.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return;
      const kept = rule.selectors.filter(matchable);
      if (kept.length === rule.selectors.length) return;
      if (kept.length) { rule.selectors = kept; return; }
      const { parent } = rule;
      rule.remove();
      if (parent.type === 'atrule' && parent.nodes.length === 0) parent.remove();
    });
  },
};

module.exports = {
  plugins: [
    // Builds only: the dev server would not notice a Bootstrap class added later.
    ...(process.env.NODE_ENV === 'production' ? [dropUnusedBootstrap] : []),
    require('tailwindcss'),
    require('autoprefixer'),
  ],
};
