import { cp, mkdir, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const destination = resolve('dist/santa');
await mkdir(destination, { recursive: true });
await cp('public/santa', destination, { recursive: true });
await copyFile('src/layers/santa/route.js', resolve(destination, 'route.js'));
await copyFile(
  'public/norsaga/santa-sleigh.glb',
  resolve(destination, 'santa-sleigh.glb'),
);
await copyFile(
  'public/norsaga/access-logo.png',
  resolve(destination, 'logo.png'),
);
await copyFile(
  'public/norsaga/favicon.png',
  resolve(destination, 'favicon.png'),
);
const cesium = resolve(destination, 'cesium');
await mkdir(cesium, { recursive: true });
for (const name of ['Cesium.js', 'Assets', 'Workers', 'ThirdParty', 'Widgets'])
  await cp(
    resolve('node_modules/cesium/Build/Cesium', name),
    resolve(cesium, name),
    { recursive: true },
  );
console.log(`Built isolated Santa replay: ${destination}`);
