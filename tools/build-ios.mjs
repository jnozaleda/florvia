// Arma dist/: lo que entra dentro de la app de iOS (Capacitor copia dist/ en ios/App/App/public).
// La web no lo usa; su raíz sigue siendo app/ + img/ + explorar/.
//   node tools/build-ios.mjs             → APNs de producción (TestFlight y App Store)
//   node tools/build-ios.mjs --sandbox   → APNs de pruebas (instalada desde Xcode)
import { readFileSync, writeFileSync, rmSync, mkdirSync, cpSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

// La app (index.html, app.js, módulos, iconos). Va a la raíz porque index.html pide rutas absolutas.
cpSync(join(ROOT, "app"), DIST, { recursive: true });

// Imágenes que el CSS y app.js referencian con ruta absoluta (/img/estilo/..., /explorar/img/...).
mkdirSync(join(DIST, "img"), { recursive: true });
cpSync(join(ROOT, "img", "estilo"), join(DIST, "img", "estilo"), { recursive: true });
mkdirSync(join(DIST, "explorar"), { recursive: true });
cpSync(join(ROOT, "explorar", "img"), join(DIST, "explorar", "img"), { recursive: true });

// Sin analítica de Cloudflare dentro de la app (la web la mantiene).
const indexPath = join(DIST, "index.html");
let html = readFileSync(indexPath, "utf8");
html = html.replace(/<!-- Cloudflare Web Analytics -->[\s\S]*?<!-- End Cloudflare Web Analytics -->/g, "");
html = html.replace(/<meta name="apple-mobile-web-app-capable" content="yes" \/>/, '<meta name="apple-mobile-web-app-capable" content="yes" />\n  <meta name="format-detection" content="telephone=no" />');
writeFileSync(indexPath, html);

// El entorno de APNs se decide en la build: una misma web sirve para iOS y para la PWA.
const sandbox = process.argv.includes("--sandbox");
const nativePath = join(DIST, "native.js");
writeFileSync(nativePath, readFileSync(nativePath, "utf8").replace("__APNS_ENV__", sandbox ? "sandbox" : "production"));

// Sin la clave de RevenueCat la app abre, pero nadie puede comprar: no debe llegar así a la App Store.
if (!/const STORE_KEY = "appl_/.test(readFileSync(nativePath, "utf8"))) {
  console.error("AVISO: falta STORE_KEY en app/native.js: las compras no funcionarán (docs/APPSTORE-PAGOS.md).");
  if (process.argv.includes("--release")) process.exit(1);
}

// Comprobación rápida: nada de rutas absolutas que no existan en dist/.
const refs = new Set([...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]));
let missing = 0;
for (const ref of refs) {
  try { statSync(join(DIST, ref.split("?")[0])); } catch { console.error(`falta ${ref}`); missing++; }
}
console.log(`dist/ listo${missing ? ` (${missing} referencias sin archivo)` : ""}`);
