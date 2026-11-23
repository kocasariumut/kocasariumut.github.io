// Head Anything project page: interactive viewer for the four jointly generated meshes of an example.
// Meshes are stored as gzip-compressed "HAM1" files (quantized uint16 positions + uint32 triangles), see decodeHAM().
// Four views share one camera motion (drag one, all follow); Normals / Shaded material toggle; meshes load lazily per example.
import * as THREE from 'three';
import { OrbitControls } from '../../js/OrbitControls.js';

const BASE = './static/examples/';
const FALLBACK_EXAMPLES = [
  { id: 'ex1', label: 'VFHQ' },
  { id: 'ex2', label: 'NeRSemble' },
  { id: 'ex3', label: 'VFHQ' },
  { id: 'ex4', label: 'VFHQ' },
  { id: 'ex5', label: 'AVA-256' },
];
const N_FRAMES = 4;
const MAX_CACHED_EXAMPLES = 2;

// ------------------------------------------------------------------ decoding
async function gunzipIfNeeded(buf) {
  const head = new Uint8Array(buf, 0, 2);
  if (!(head[0] === 0x1f && head[1] === 0x8b)) return buf;          // server already decompressed it
  if ('DecompressionStream' in window) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }
  const pako = await import('https://cdn.jsdelivr.net/npm/pako@2.1.0/dist/pako.esm.mjs');
  const out = pako.ungzip(new Uint8Array(buf));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

function decodeHAM(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'HAM1') throw new Error('not a HAM1 mesh');
  const nV = dv.getUint32(4, true), nF = dv.getUint32(8, true);
  const bmin = [dv.getFloat32(12, true), dv.getFloat32(16, true), dv.getFloat32(20, true)];
  const bmax = [dv.getFloat32(24, true), dv.getFloat32(28, true), dv.getFloat32(32, true)];
  const q = new Uint16Array(buf, 36, nV * 3);
  let off = 36 + nV * 6;
  off += (4 - (off % 4)) % 4;
  const index = new Uint32Array(buf, off, nF * 3);
  const pos = new Float32Array(nV * 3);
  const s = [(bmax[0] - bmin[0]) / 65535, (bmax[1] - bmin[1]) / 65535, (bmax[2] - bmin[2]) / 65535];
  for (let i = 0; i < nV; i++) {
    pos[3 * i] = bmin[0] + q[3 * i] * s[0];
    pos[3 * i + 1] = bmin[1] + q[3 * i + 1] * s[1];
    pos[3 * i + 2] = bmin[2] + q[3 * i + 2] * s[2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const geoCache = new Map();     // url -> Promise<BufferGeometry>
const cacheOrder = [];          // example ids, most recent last

async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status + ' ' + url);
  const total = Number(r.headers.get('Content-Length')) || 0;
  if (!r.body || !r.body.getReader) return r.arrayBuffer();
  const reader = r.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (onProgress) onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

function loadGeometry(url, onProgress) {
  if (!geoCache.has(url)) {
    geoCache.set(url, fetchWithProgress(url, onProgress)
      .then(gunzipIfNeeded)
      .then(decodeHAM));
  }
  return geoCache.get(url);
}

function touchCache(exId) {
  const i = cacheOrder.indexOf(exId);
  if (i >= 0) cacheOrder.splice(i, 1);
  cacheOrder.push(exId);
  while (cacheOrder.length > MAX_CACHED_EXAMPLES) {
    const old = cacheOrder.shift();
    for (let f = 0; f < N_FRAMES; f++) {
      const url = `${BASE}${old}/mesh${f}.bin`;
      const p = geoCache.get(url);
      if (p) { p.then(g => g.dispose()).catch(() => {}); geoCache.delete(url); }
    }
  }
}

// ------------------------------------------------------------------ materials
// "Shaded" = the exact shading of the paper figures and the page videos (pixal3d_jointgen tools/video4d/render_seq.py):
//   colour = (0.35 + 0.58 max(n.L, 0) + 0.1 max(n.H, 0)^40) * base,  base = (0.93, 0.89, 0.85),
// with the light fixed to the camera and the result written straight to the screen (no lighting model / tone mapping on top).
// render_seq's LIGHT (-0.35, 0.45, -0.82) is given in OpenCV camera axes (x right, y down, z away from the viewer);
// in three.js view axes (x right, y up, z towards the viewer) it is (-0.35, -0.45, 0.82).
const PAPER_LIGHT = new THREE.Vector3(-0.35, -0.45, 0.82).normalize();
const PAPER_HALF = PAPER_LIGHT.clone().add(new THREE.Vector3(0, 0, 1)).normalize();
const paperShaded = new THREE.ShaderMaterial({
  uniforms: {
    uLight: { value: PAPER_LIGHT },
    uHalf: { value: PAPER_HALF },
    uBase: { value: new THREE.Vector3(0.93, 0.89, 0.85) },
  },
  vertexShader: `
    varying vec3 vN;
    void main() {
      vN = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform vec3 uLight;
    uniform vec3 uHalf;
    uniform vec3 uBase;
    varying vec3 vN;
    void main() {
      vec3 n = normalize(vN);
      if (!gl_FrontFacing) n = -n;          // double-sided: crumpled hair / cloth patches seen from behind
      float lum = 0.35 + 0.58 * max(dot(n, uLight), 0.0) + 0.1 * pow(max(dot(n, uHalf), 0.0), 40.0);
      gl_FragColor = vec4(clamp(lum * uBase, 0.0, 1.0), 1.0);
    }`,
  side: THREE.DoubleSide,
});

const materials = {   // double-sided: a few crumpled hair / cloth patches are seen from behind
  normals: new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }),
  shaded: paperShaded,
};
let currentMaterial = 'normals';

// ------------------------------------------------------------------ one view
class View {
  constructor(el) {
    this.el = el;
    this.loading = el.querySelector('.ha-loading');
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.setClearColor(0xffffff, 1);
    el.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(28, 1, 0.05, 20);
    this.camera.position.set(0, 0, 2.45);
    this.scene.add(this.camera);                      // both materials light in view space (no scene lights needed)

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.mesh = null;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.enablePan = false;
    this.controls.minDistance = 0.9;
    this.controls.maxDistance = 5.0;
    this.controls.maxPolarAngle = Math.PI / 2 + 0.5;   // at most ~29 deg below the head (the bust is open at the bottom)
    this.controls.saveState();
    this.resize();
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setStatus(text) {
    this.loading.textContent = text || '';
    this.loading.style.display = text ? 'flex' : 'none';
  }

  setGeometry(geo) {
    if (this.mesh) this.group.remove(this.mesh);
    this.mesh = new THREE.Mesh(geo, materials[currentMaterial]);
    this.group.add(this.mesh);
  }

  clear() {
    if (this.mesh) this.group.remove(this.mesh);
    this.mesh = null;
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

// ------------------------------------------------------------------ page logic
const section = document.getElementById('interactive-results');
if (section) setup();

async function setup() {
  let examples = FALLBACK_EXAMPLES;
  try {
    const r = await fetch(`${BASE}examples.json`);
    if (r.ok) {
      const j = await r.json();
      const list = Array.isArray(j) ? j : (j.examples || []);
      if (list.length) examples = list.map((e, i) => ({ id: e.id || `ex${i + 1}`, label: e.label || (FALLBACK_EXAMPLES[i] || {}).label || `Example ${i + 1}` }));
    }
  } catch (e) { /* keep fallback */ }

  const tabs = section.querySelector('.ha-example-tabs');
  examples.forEach((ex, i) => {
    const b = document.createElement('button');
    b.className = 'ha-tab';
    b.type = 'button';
    b.innerHTML = `<img src="${BASE}${ex.id}/img0.jpg" alt="Example ${i + 1}" loading="lazy"><span>${ex.label}</span>`;
    b.addEventListener('click', () => selectExample(i));
    tabs.appendChild(b);
  });

  const cells = [...section.querySelectorAll('.ha-cell')];
  let views = null;
  let current = -1;
  let visible = false;
  let autoSwing = true;
  let syncing = false;
  const clock = new THREE.Clock();

  function initViews() {
    views = cells.map(c => new View(c.querySelector('.ha-viewer')));
    views.forEach((v, i) => {
      v.controls.addEventListener('start', () => { autoSwing = false; });
      v.controls.addEventListener('change', () => {
        if (syncing || !section.querySelector('#ha-link').checked) return;
        syncing = true;
        views.forEach((o, j) => {
          if (j === i) return;
          o.camera.position.copy(v.camera.position);
          o.camera.quaternion.copy(v.camera.quaternion);
          o.controls.target.copy(v.controls.target);
          o.controls.update();
        });
        syncing = false;
      });
    });
    window.addEventListener('resize', () => views.forEach(v => v.resize()));
    requestAnimationFrame(loop);
  }

  function loop() {
    requestAnimationFrame(loop);
    if (!visible || !views) return;
    const t = clock.getElapsedTime();
    if (autoSwing) views.forEach(v => { v.group.rotation.y = 0.55 * Math.sin(t * 0.7); });
    views.forEach(v => v.render());
  }

  function selectExample(i) {
    if (i === current) return;
    current = i;
    const ex = examples[i];
    [...tabs.children].forEach((b, j) => b.classList.toggle('is-active', j === i));
    touchCache(ex.id);
    cells.forEach((c, f) => {
      c.querySelector('img.ha-input').src = `${BASE}${ex.id}/img${f}.jpg`;
      const v = views[f];
      v.clear();
      v.setStatus('Loading mesh…');
      loadGeometry(`${BASE}${ex.id}/mesh${f}.bin`, (got, total) => {
        if (current === i) v.setStatus(total ? `Loading mesh… ${(got / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB` : `Loading mesh… ${(got / 1e6).toFixed(1)} MB`);
      })
        .then(geo => { if (current === i) { v.setGeometry(geo); v.setStatus(''); } })
        .catch(err => { console.error(err); if (current === i) v.setStatus('Mesh not available'); });
    });
  }

  const matQ = new URLSearchParams(location.search).get('mat');   // ?mat=shaded opens in shaded mode
  if (matQ === 'shaded' || matQ === 'normals') {
    currentMaterial = matQ;
    const radio = section.querySelector(`input[name="ha-material"][value="${matQ}"]`);
    if (radio) radio.checked = true;
  }
  section.querySelectorAll('input[name="ha-material"]').forEach(r => r.addEventListener('change', () => {
    currentMaterial = r.value;
    if (views) views.forEach(v => { if (v.mesh) v.mesh.material = materials[currentMaterial]; });
  }));
  section.querySelector('#ha-reset').addEventListener('click', () => {
    if (!views) return;
    views.forEach(v => { v.controls.reset(); v.group.rotation.y = 0; });
    autoSwing = true;
    clock.start();
  });

  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      visible = e.isIntersecting;
      if (visible && !views) {
        initViews();
        const q = parseInt(new URLSearchParams(location.search).get('ex') || '1', 10);   // ?ex=N opens example N
        selectExample(Math.min(Math.max((isNaN(q) ? 1 : q) - 1, 0), examples.length - 1));
      }
      if (visible && views) views.forEach(v => v.resize());
    });
  }, { rootMargin: '200px 0px' });
  io.observe(section);
}
