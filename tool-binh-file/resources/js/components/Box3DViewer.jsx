import React, { forwardRef, memo, useEffect, useImperativeHandle, useRef } from 'react';
import { frameBox } from '../engine/boxCamera';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

import { PAPER_MATERIALS, FINISH_MODES } from '../engine/boxMaterials';
import { checkFlaps, paperPrisms } from '../engine/boxInterference';
export { PAPER_MATERIALS, FINISH_MODES };

// Neutral studio with two large softboxes for the varnish and metallic reflections.
function studioLighting(renderer) {
  const canvas = document.createElement('canvas');
  canvas.width=512;
  canvas.height=256;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#56616e';
  ctx.fillRect(0,0,512,256);
  ctx.fillStyle='#fff';
  for (const x of [44,208,382]) ctx.fillRect(x,44,42,96);
  ctx.fillRect(0,0,512,32);
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  const generator=new THREE.PMREMGenerator(renderer);
  const target=generator.fromEquirectangular(texture);
  generator.dispose();
  texture.dispose();
  return target;
}

function createLabelSprite(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = 'rgba(8, 127, 91, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(6, 8, 244, 48, 20);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#17212F';
  ctx.font = 'bold 26px Inter, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(28, 7, 1);
  sprite.renderOrder = 10;
  return sprite;
}

function buildSolidPanelMesh(
  nodeId,
  panelLabel,
  panelDims,
  localPoly,
  rawWorldPoly,
  bounds,
  outerMat,
  innerMat,
  edgeMat,
  thicknessMm,
  showEdges,
  showLabels3D,
  panelMeshMap,
  localHinge = null
) {
  const group = new THREE.Group();
  const shape = new THREE.Shape();

  localPoly.forEach(([px, py], idx) => {
    if (idx === 0) shape.moveTo(px, -py);
    else shape.lineTo(px, -py);
  });
  shape.closePath();

  const t = Math.max(0.28, thicknessMm || 0.4);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: t,
    bevelEnabled: false,
    curveSegments: 1,
  });

  // ExtrudeGeometry builds in XY plane with Z in [0, t].
  // After rotateX(-PI/2): local (x, y, z) -> (x, z, -y) so +Z extrusion becomes +Y thickness.
  // Compute planar UVs from rawWorldPoly bounding offset so artwork aligns 1:1 with 2D dieline.
  const dxWorld = rawWorldPoly[0][0] - localPoly[0][0];
  const dyWorld = rawWorldPoly[0][1] - localPoly[0][1];
  const pos = geo.attributes.position;
  const uvs = geo.attributes.uv;
  if (uvs) {
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + dxWorld;
      const wy = -pos.getY(i) + dyWorld;
      uvs.setXY(i, wx / Math.max(1, bounds.width), 1 - wy / Math.max(1, bounds.height));
    }
    uvs.needsUpdate = true;
  }

  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -t / 2, 0);

  // Clone material per panel so hover emissive highlighting can target one panel without affecting others
  const pOuter = outerMat.clone();
  const pInner = innerMat.clone();
  const pEdge = edgeMat.clone();
  // ExtrudeGeometry groups: group 0 = front/back caps, group 1 = side walls
  // Split cap triangles by normal.y so top (+Y = inner) and bottom (-Y = outer) get distinct materials
  const norm = geo.attributes.normal;
  if (geo.groups.length >= 2 && norm) {
    const idxAttr = geo.index;
    const capGroup = geo.groups[0];
    const sideGroup = geo.groups[1];
    const newGroups = [];
    // Group 0: inner (+Y), Group 1: outer (-Y), Group 2: side walls
    if (!idxAttr) {
      // Non-indexed ExtrudeGeometry: inspect each triangle (3 vertices)
      for (let triStart = capGroup.start; triStart < capGroup.start + capGroup.count; triStart += 3) {
        const ny = norm.getY(triStart);
        const matIdx = ny >= 0 ? 0 : 1;
        const last = newGroups[newGroups.length - 1];
        if (last && last.materialIndex === matIdx) {
          last.count += 3;
        } else {
          newGroups.push({ start: triStart, count: 3, materialIndex: matIdx });
        }
      }
      newGroups.push({ start: sideGroup.start, count: sideGroup.count, materialIndex: 2 });
      geo.groups = newGroups;
    }
  }

  const mesh = new THREE.Mesh(geo, [pInner, pOuter, pEdge]);
  mesh.castShadow = true;
  // Panels don't receive shadows: self-shadowing on 0.4mm-thick extrusions caused striped "shadow acne"
  mesh.receiveShadow = false;
  mesh.userData = { panelId: nodeId, panelLabel, panelDims };
  group.add(mesh);

  if (nodeId) {
    panelMeshMap.set(nodeId, { mesh, prisms: paperPrisms(localPoly, thicknessMm || t), mats: [pInner, pOuter, pEdge], label: panelLabel, dims: panelDims });
  }

  if (showLabels3D && panelLabel && panelDims && panelDims.w >= 20 && panelDims.h >= 16) {
    let lcx = 0, lcy = 0;
    for (const [px, py] of localPoly) {
      lcx += px;
      lcy += py;
    }
    lcx /= localPoly.length;
    lcy /= localPoly.length;
    const sprite = createLabelSprite(panelLabel);
    sprite.position.set(lcx, 0, lcy);
    panelMeshMap.get(nodeId).sprite = sprite;
    group.add(sprite);
  }

  if (showEdges) {
    // Draw dieline cut/panel outline on BOTH inner (+Y) and outer (-Y) surfaces
    const innerEdgePts = localPoly.map(([px, py]) => new THREE.Vector3(px, t / 2 + 0.08, py));
    innerEdgePts.push(innerEdgePts[0].clone());
    const outerEdgePts = localPoly.map(([px, py]) => new THREE.Vector3(px, -t / 2 - 0.08, py));
    outerEdgePts.push(outerEdgePts[0].clone());

    const edgeLineMat = new THREE.LineBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.75 });
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(innerEdgePts), edgeLineMat));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(outerEdgePts), edgeLineMat));

    // Draw crease/fold hinge line in red on BOTH surfaces so fold lines match the 2D dieline
    if (localHinge && localHinge.length === 2) {
      const [[hx1, hy1], [hx2, hy2]] = localHinge;
      const creaseMat = new THREE.LineBasicMaterial({ color: 0xdc2626, transparent: true, opacity: 0.9 });
      const innerCrease = [new THREE.Vector3(hx1, t / 2 + 0.12, hy1), new THREE.Vector3(hx2, t / 2 + 0.12, hy2)];
      const outerCrease = [new THREE.Vector3(hx1, -t / 2 - 0.12, hy1), new THREE.Vector3(hx2, -t / 2 - 0.12, hy2)];
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(innerCrease), creaseMat));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(outerCrease), creaseMat));
    }
  }

  return group;
}

// Test the anchor against the actual paper, so a label is either readable in full
// or hidden when another face covers it. Do not include labels in the raycast.
function updatePanelLabels(state) {
  const {camera, rootWrapper, panelMeshMap} = state;
  if (!rootWrapper || !state.hasLabels) return;
  rootWrapper.updateMatrixWorld(true);
  const meshes = Array.from(panelMeshMap.values(), entry => entry.mesh);
  const ray = new THREE.Raycaster();
  const view = camera.getWorldDirection(new THREE.Vector3());
  const anchor = new THREE.Vector3();
  const placed = [];
  for (const {mesh,sprite} of panelMeshMap.values()) {
    if (!sprite) continue;
    sprite.getWorldPosition(anchor);
    ray.set(camera.position, anchor.sub(camera.position).normalize());
    sprite.visible = ray.intersectObjects(meshes, false)[0]?.object === mesh;
    if (!sprite.visible) continue;
    const distance = sprite.getWorldPosition(anchor).sub(camera.position).dot(view);
    const units = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov/2)) / Math.max(1,state.renderer.domElement.clientHeight);
    sprite.scale.set(92*units,23*units,1);
    sprite.getWorldPosition(anchor).project(camera);
    const x = anchor.x*state.renderer.domElement.clientWidth/2;
    const y = anchor.y*state.renderer.domElement.clientHeight/2;
    sprite.visible = !placed.some(p=>Math.abs(p.x-x)<92 && Math.abs(p.y-y)<24);
    if (sprite.visible) placed.push({x,y});
  }
}

function getFriendlyPanelLabel(node) {
  if (node.label) return node.label;
  if (node.name) return node.name;
  const id = String(node.id || '').toLowerCase();
  const map = {
    back: 'Mặt sau',
    front: 'Mặt trước',
    left: 'Mặt trái',
    right: 'Mặt phải',
    glue: 'Tai dán',
    top_tuck: 'Lưỡi gài trên',
    top: 'Nắp trên',
    bot_tuck: 'Lưỡi gài đáy',
    bottom: 'Nắp đáy',
    dust: 'Tai bụi',
    base: 'Đáy hộp',
    wall_top: 'Vách trên',
    wall_bot: 'Vách dưới',
    wall_left: 'Vách trái',
    wall_right: 'Vách phải',
  };
  for (const [k, v] of Object.entries(map)) {
    if (id === k || id.includes(k)) return v;
  }
  return id || 'Mặt hộp';
}

function getPolyDims(poly) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly || []) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    w: Math.round((maxX - minX) * 10) / 10,
    h: Math.round((maxY - minY) * 10) / 10,
  };
}

function buildFoldHierarchy(
  node,
  bounds,
  outerMat,
  innerMat,
  edgeMat,
  thicknessMm,
  showEdges,
  showLabels3D,
  animNodes,
  panelMeshMap,
  parentOrigin = [0, 0]
) {
  const pivot = new THREE.Group();

  if (node.hinge) {
    const [x1, y1] = node.hinge.p1;
    const [x2, y2] = node.hinge.p2;
    pivot.position.set(x1 - parentOrigin[0], 0, y1 - parentOrigin[1]);

    const axis = new THREE.Vector3(x2 - x1, 0, y2 - y1).normalize();

    let cx = 0,
      cy = 0;
    for (const [px, py] of node.polygon) {
      cx += px;
      cy += py;
    }
    cx /= node.polygon.length;
    cy /= node.polygon.length;

    const vx = cx - x1;
    const vz = cy - y1;
    const crossY = axis.z * vx - axis.x * vz;
    const sign = crossY >= 0 ? 1 : -1;

    animNodes.push({
      pivot,
      axis,
      targetRad: sign * ((node.foldAngleDeg * Math.PI) / 180),
      window: node.foldWindow || [0, 1],
      // Give folded inner tabs a paper layer of clearance from the lid/wall.
      inset: /^(dust-|top-tuck$|bottom-tuck$|glue-tab$)/.test(node.id)
        ? Math.max(.28, thicknessMm) + .15 : 0,
    });

    const localPoly = node.polygon.map(([px, py]) => [px - x1, py - y1]);
    const localHinge = [
      [0, 0],
      [x2 - x1, y2 - y1],
    ];
    pivot.add(
      buildSolidPanelMesh(
        node.id,
        getFriendlyPanelLabel(node),
        getPolyDims(node.polygon),
        localPoly,
        node.polygon,
        bounds,
        outerMat,
        innerMat,
        edgeMat,
        thicknessMm,
        showEdges,
        showLabels3D,
        panelMeshMap,
        localHinge
      )
    );

    for (const child of node.children || []) {
      pivot.add(
        buildFoldHierarchy(
          child,
          bounds,
          outerMat,
          innerMat,
          edgeMat,
          thicknessMm,
          showEdges,
          showLabels3D,
          animNodes,
          panelMeshMap,
          [x1, y1]
        )
      );
    }
  } else {
    let cx = 0,
      cy = 0;
    for (const [px, py] of node.polygon) {
      cx += px;
      cy += py;
    }
    cx /= node.polygon.length;
    cy /= node.polygon.length;

    const localPoly = node.polygon.map(([px, py]) => [px - cx, py - cy]);
    pivot.add(
      buildSolidPanelMesh(
        node.id,
        getFriendlyPanelLabel(node),
        getPolyDims(node.polygon),
        localPoly,
        node.polygon,
        bounds,
        outerMat,
        innerMat,
        edgeMat,
        thicknessMm,
        showEdges,
        showLabels3D,
        panelMeshMap
      )
    );

    for (const child of node.children || []) {
      pivot.add(
        buildFoldHierarchy(
          child,
          bounds,
          outerMat,
          innerMat,
          edgeMat,
          thicknessMm,
          showEdges,
          showLabels3D,
          animNodes,
          panelMeshMap,
          [cx, cy]
        )
      );
    }
  }

  for (const child of node.children || []) {
    const panel=panelMeshMap.get(child.id);
    if(panel) panel.parent=node.id;
  }
  return pivot;
}

const Box3DViewer = forwardRef(function Box3DViewer(
  {
    dieline,
    foldProgress = 1,
    materialKey = 'ivory',
    finishMode = 'standard',
    layers, cubeRef, onPick, warningIds, onTextureState,
    artworkDataUrl = null,
    innerArtworkDataUrl = null,
    cameraPreset = 'iso',
    autoRotate = false,
    showGrid = true,
    onOrbit,
    viewRevision = 0,
    showEdges = true,
    xray = false,
    showLabels3D = true,
    hoveredPanelId = null,
    onHoverPanel = null,
  },
  ref
) {
  const [unavailable,setUnavailable] = React.useState(false);
  const mountRef = useRef(null);
  const orbitRef = useRef(onOrbit);
  orbitRef.current = onOrbit;
  const stateRef = useRef({
    animNodes: [],
    panelMeshMap: new Map(),
    rootWrapper: null,
    camera: null,
    controls: null,
    renderer: null,
    scene: null,
    grid: null,
  });

  useImperativeHandle(ref, () => ({
    zoom: factor => {
      const state = stateRef.current;
      const { camera, controls } = state;
      if (!controls || !camera) return;
      const direction = camera.position.clone().sub(controls.target);
      const distance = THREE.MathUtils.clamp(direction.length() / factor, controls.minDistance, controls.maxDistance);
      state.follow = false;
      camera.position.copy(controls.target).add(direction.setLength(distance));
      controls.update();
      state.invalidate?.();
    },
    fit: () => {
      stateRef.current.follow = true;
      frameBox(stateRef.current);
    },
    // Apply fold progress directly to the 3D scene (no React re-render) — used by the fold animation loop
    setFold: (p) => {
      const { animNodes, rootWrapper } = stateRef.current;
      if (!rootWrapper || !dieline) return;
      applyFoldToNodes(animNodes, rootWrapper, dieline.uprightRotateX || 0, p);
      frameBox(stateRef.current, null, stateRef.current.follow);
      stateRef.current.invalidate?.();
    },
    scan: () => {
      const {rootWrapper,animNodes,panelMeshMap}=stateRef.current;
      if (!rootWrapper) return null;
      const found=new Map();
      const apply=p=>{
        applyFoldToNodes(animNodes,rootWrapper,dieline.uprightRotateX||0,p);
        rootWrapper.updateMatrixWorld(true);
      };
      try {
        for (let step=0;step<=100;step++) {
          apply(step/100);
          for (const ids of checkFlaps(panelMeshMap)) {
            const key=ids.join(':');
            let hit=found.get(key);
            if (!hit) {
              hit={ids,steps:[]};
              found.set(key,hit);
            }
            hit.steps.push(step);
          }
        }
        return Array.from(found.values(),({ids,steps})=>({
          ids,step:steps[Math.floor(steps.length/2)],closed:steps.at(-1)===100,
        })).sort((a,b)=>Number(b.closed)-Number(a.closed) || a.step-b.step);
      } finally {
        apply(foldProgress);
        stateRef.current.invalidate?.();
      }
    },
    capturePng: async (longEdge) => {
      const { renderer, scene, camera, grid, ground } = stateRef.current;
      if (!renderer || !scene || !camera) return null;
      const {rootWrapper,panelMeshMap}=stateRef.current;
      if (!rootWrapper || stateRef.current.pending) throw new Error('Chờ tải thiết kế.');
      const size = renderer.getSize(new THREE.Vector2());
      const ratio = renderer.getPixelRatio();
      const scale = longEdge/Math.max(size.x,size.y);
      const hidden = [];
      const highlights = [];
      const prevGroundVis=ground.visible,prevGridVis=grid.visible;
      try {
        grid.visible=ground.visible=false;
        rootWrapper.traverse(obj=>{
          if ((obj.isSprite || obj.isLine) && obj.visible) { hidden.push(obj);obj.visible=false; }
        });
        for(const {mats} of panelMeshMap.values()) for(const mat of mats) {
          highlights.push([mat,mat.emissiveIntensity]);
          mat.emissiveIntensity=0;
        }
        renderer.setDrawingBufferSize(Math.round(size.x*scale),Math.round(size.y*scale),1);
        renderer.render(scene,camera);
        return new Promise((resolve,reject)=>renderer.domElement.toBlob(blob=>
          blob ? resolve(blob) : reject(new Error('PNG')), 'image/png'));
      } finally {
        grid.visible=prevGridVis;
        ground.visible=prevGroundVis;
        for (const obj of hidden) obj.visible=true;
        for (const [mat,intensity] of highlights) mat.emissiveIntensity=intensity;
        renderer.setDrawingBufferSize(size.x,size.y,ratio);
        stateRef.current.drawViewport();
      }
    },
    exportGlb: () =>
      new Promise((resolve, reject) => {
        const { rootWrapper } = stateRef.current;
        if (!rootWrapper) return reject(new Error('No 3D model loaded'));
        const exporter = new GLTFExporter();
        // Snapshot the folded panels without editor guides or hover/collision highlights.
        const model = rootWrapper.clone();
        model.traverse(obj => {
          if (obj.isLine || obj.isSprite) obj.visible = false;
          if (!obj.isMesh || !Array.isArray(obj.material)) return;
          obj.material = obj.material.map(source => {
            const mat = source.clone();
            mat.emissive?.setHex(0);
            return mat;
          });
        });
        exporter.parse(
          model,
          (result) => resolve(result),
          (err) => reject(err),
          { binary: true }
        );
      }),
  }));

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 720;
    const height = container.clientHeight || 560;

    const scene = new THREE.Scene();
    // Let the viewport background show through without baking it into PNG exports.

    const camera = new THREE.PerspectiveCamera(38, width / height, 1, 4000);
    camera.position.set(220, 190, 260);

    // Detect CPU-only WebGL (SwiftShader / Microsoft Basic Render / llvmpipe) so we can drop costly effects.
    const isSoftwareGL = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl2') || probe.getContext('webgl');
        if (!gl) return true;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const name = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /swiftshader|basic render|llvmpipe|software|microsoft basic/i.test(name);
      } catch {
        return false;
      }
    })();
    stateRef.current.isSoftwareGL = isSoftwareGL;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGL,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setUnavailable(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGL ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.shadowMap.enabled = !isSoftwareGL;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.minDistance = 60;
    controls.maxDistance = 1400;

    const studio = studioLighting(renderer);
    scene.environment = studio.texture;
    scene.environmentIntensity = .58;
    const ambient = new THREE.HemisphereLight(0xffffff, 0xdfe6f0, 1.55);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xfff9ee, 1.75);
    keyLight.position.set(-140, 520, 215);
    keyLight.shadow.radius = 6;
    keyLight.castShadow = !isSoftwareGL;
    keyLight.shadow.mapSize.set(1024, 1024);
    // Bias values remove "shadow acne" (the striped moiré bands on panels)
    keyLight.shadow.bias = -0.0008;
    keyLight.shadow.normalBias = 0.6;
    const sc = keyLight.shadow.camera;
    sc.left = -320;
    sc.right = 320;
    sc.top = 320;
    sc.bottom = -320;
    sc.near = 50;
    sc.far = 1400;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xf0fdf4, 0.45);
    fillLight.position.set(-220, 150, -180);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(1000, 40, 0xb6c5c7, 0xcbd5d9);
    grid.material.transparent = true;
    grid.material.opacity = .52;
    grid.material.depthWrite = false;
    grid.position.y = -95;
    scene.add(grid);

    // Dedicated ground plane receives the box's soft shadow (panels themselves don't self-shadow)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1200, 1200),
      new THREE.ShadowMaterial({ opacity: 0.105, color: 0x152639 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -94.9;
    ground.receiveShadow = true;
    ground.visible = !isSoftwareGL;
    scene.add(ground);

    stateRef.current.scene = scene;
    stateRef.current.camera = camera;
    stateRef.current.controls = controls;
    stateRef.current.renderer = renderer;
    stateRef.current.grid = grid;
    stateRef.current.ground = ground;
    stateRef.current.follow = true;
    const beginInteraction = () => {
      stateRef.current.follow = false;
      orbitRef.current?.();
    };
    controls.addEventListener('start', beginInteraction);

    // On-demand rendering: only draw a frame when something actually changed
    // (camera move, damping settle, auto-rotate, fold change, texture load, hover highlight).
    let needsRender = true;
    const invalidate = () => {
      needsRender = true;
    };
    stateRef.current.invalidate = invalidate;
    controls.addEventListener('change', invalidate);

    // Only swap materials during a viewport draw. PNG and GLB always use the paper.
    const translucent = (color, opacity) => new THREE.MeshBasicMaterial({
      color, opacity, transparent:true, depthWrite:false, side:THREE.DoubleSide, toneMapped:false,
    });
    const films = {
      shell:translucent(0x829bb5,.085),
      tuck:translucent(0x009879,.66),
      flap:translucent(0x4496e8,.33),
      warning:translucent(0xff6226,.7),
      hover:translucent(0x00bbab,.35),
    };
    stateRef.current.drawViewport = () => {
      const state = stateRef.current;
      if (!state.xray) return renderer.render(scene, camera);
      const original = new Map();
      try {
        for (const [id, {mesh,outline}] of state.panelMeshMap) {
          original.set(mesh,mesh.material);
          mesh.material = outline?.visible ? films.warning
            : id === state.hover ? films.hover
            : id.endsWith('-tuck') ? films.tuck
            : /^(dust-|tab-|glue-|bottom-(front|back)$)/.test(id) ? films.flap
            : films.shell;
        }
        renderer.render(scene, camera);
      } finally {
        for (const [mesh,material] of original) mesh.material = material;
      }
    };
    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (document.hidden) return;
      const moved = controls.update();
      if (moved || needsRender || controls.autoRotate) {
        needsRender = false;
        if (cubeRef.current) {
          // CSS and world Y run in opposite directions.
          const q=camera.quaternion;
          const m=new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(q.x,-q.y,q.z,q.w));
          cubeRef.current.style.transform='matrix3d('+m.elements.join(',')+')';
        }
        updatePanelLabels(stateRef.current);
        stateRef.current.drawViewport();
      }
    };
    animate();

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 720;
      const h = container.clientHeight || 560;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      frameBox(stateRef.current, null, stateRef.current.follow);
      invalidate();
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    if (ro) ro.observe(container);
    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', handleResize);
      controls.removeEventListener('change', invalidate);
      controls.removeEventListener('start', beginInteraction);
      controls.dispose();
      disposeObject3D(stateRef.current.rootWrapper);
      ground.geometry.dispose();
      ground.material.dispose();
      grid.geometry.dispose();
      grid.material.dispose();
      for (const film of Object.values(films)) film.dispose();
      studio.dispose();
      renderer.dispose();
      renderer.forceContextLoss?.();
      renderer.domElement.remove();
      stateRef.current.rootWrapper = null;
      if (hoverRef.current.raf) cancelAnimationFrame(hoverRef.current.raf);
      hoverRef.current.raf = 0;
    };
  }, []);

  useEffect(() => {
    if (stateRef.current.grid) stateRef.current.grid.visible = showGrid;
    const { controls } = stateRef.current;
    if (controls) {
      controls.autoRotate = autoRotate;
      controls.autoRotateSpeed = 1.8;
    }
    stateRef.current.invalidate?.();
  }, [autoRotate, showGrid]);

  useEffect(() => {
    const { scene, rootWrapper } = stateRef.current;
    if (!scene || !dieline) return;

    if (rootWrapper) {
      scene.remove(rootWrapper);
      // Free GPU memory from the previous model (geometries, cloned materials, textures, label canvases)
      disposeObject3D(rootWrapper);
    }

    const preset = PAPER_MATERIALS[materialKey] || PAPER_MATERIALS.ivory;
    const finish = FINISH_MODES.standard;

    const innerMat = new THREE.MeshStandardMaterial({
      color: innerArtworkDataUrl ? 0xffffff : preset.inner,
      roughness: Math.min(1, preset.roughness * finish.roughnessMul),
      metalness: finish.metalness * 0.4,
    });

    const outerMat = new THREE.MeshPhysicalMaterial({
      color: artworkDataUrl ? 0xffffff : finish.tint || preset.outer,
      roughness: Math.min(1, Math.max(0.08, preset.roughness * finish.roughnessMul)),
      metalness: finish.metalness,
    });

    const edgeMat = new THREE.MeshStandardMaterial({
      color: preset.edge || preset.inner,
      roughness: 0.85,
      metalness: 0.02,
    });

    const animNodes = [];
    const panelMeshMap = new Map();
    const wrapper = new THREE.Group();
    const boxHierarchy = buildFoldHierarchy(
      dieline.rootPanel,
      dieline.bounds,
      outerMat,
      innerMat,
      edgeMat,
      dieline.params.thickness || 0.4,
      showEdges,
      showLabels3D,
      animNodes,
      panelMeshMap
    );

    const state=stateRef.current;
    state.pending = Number(!!artworkDataUrl)+Number(!!innerArtworkDataUrl);
    let failed=false;
    onTextureState(state.pending ? 'loading' : 'ready');
    function loaded(error=false) {
      if (state.rootWrapper!==wrapper) return;
      failed ||= error;
      if (--state.pending===0) onTextureState(failed?'error':'ready');
    }
    const applyTexToAll = (url, matIndex) => {
      if (!url) return;
      const loader = new THREE.TextureLoader();
      loader.load(url, (tex) => {
        if (stateRef.current.rootWrapper !== wrapper) { tex.dispose(); return; }
        // Composite transparent ink over the chosen paper for the mockup only.
        const surface=document.createElement('canvas');
        surface.width=tex.image.width;
        surface.height=tex.image.height;
        const ctx=surface.getContext('2d');
        ctx.fillStyle='#'+(matIndex===1?preset.outer:preset.inner).toString(16).padStart(6,'0');
        ctx.fillRect(0,0,surface.width,surface.height);
        ctx.drawImage(tex.image,0,0);
        tex.image=surface;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = stateRef.current.isSoftwareGL ? 1 : 4;
        for (const entry of panelMeshMap.values()) {
          entry.mats[matIndex].map = tex;
          entry.mats[matIndex].needsUpdate = true;
        }
        loaded();
        stateRef.current.invalidate?.();
      },undefined,()=>loaded(true));
    };

    applyTexToAll(innerArtworkDataUrl, 0);
    applyTexToAll(artworkDataUrl, 1);

    wrapper.add(boxHierarchy);
    // Upright cartons: the printed outside faces +Y on the flat net.
    // Fold towards -Y so the top edge (-Z) rotates up and the front faces +Z.
    // Trays stay open towards +Y with their inside visible.
    if (dieline.uprightRotateX) {
      for (const {mesh,mats} of panelMeshMap.values()) {
        mesh.material = [mats[1],mats[0],mats[2]];
      }
      for (const node of animNodes) node.targetRad *= -1;
    }
    stateRef.current.hasLabels = showLabels3D;
    scene.add(wrapper);

    stateRef.current.rootWrapper = wrapper;
    stateRef.current.animNodes = animNodes;
    stateRef.current.panelMeshMap = panelMeshMap;

    applyFoldToNodes(animNodes, wrapper, dieline.uprightRotateX || 0, foldProgress);
    frameBox(stateRef.current, null, false);
    stateRef.current.invalidate?.();
  }, [dieline, materialKey, artworkDataUrl, innerArtworkDataUrl, showEdges, showLabels3D]);

  useEffect(()=>{
    const preset=PAPER_MATERIALS[materialKey] || PAPER_MATERIALS.ivory;
    for (const [id,entry] of stateRef.current.panelMeshMap) {
      const mode=FINISH_MODES[layers[id]?.finish] || FINISH_MODES[finishMode] || FINISH_MODES.standard;
      const mat=entry.mats[1];
      mat.color.setHex(mode.tint || (artworkDataUrl ? 0xffffff : preset.outer));
      mat.metalness=mode.metalness;
      mat.roughness=Math.max(.06,Math.min(1,preset.roughness*mode.roughnessMul));
      mat.clearcoat=mode.coat || 0;
      mat.clearcoatRoughness=mode.coat===1 ? .045 : .2;
      mat.envMapIntensity=mode.tint ? 2.3 : 1;
      mat.needsUpdate=true;
    }
    stateRef.current.invalidate?.();
  },[dieline,materialKey,finishMode,layers,artworkDataUrl,innerArtworkDataUrl,showEdges,showLabels3D]);

  useEffect(() => {
    stateRef.current.xray = xray;
    stateRef.current.hover = hoveredPanelId;
    stateRef.current.invalidate?.();
  }, [xray, hoveredPanelId]);

  // Sync 2D -> 3D hovered panel highlight
  useEffect(() => {
    const { panelMeshMap } = stateRef.current;
    for (const [id, entry] of panelMeshMap.entries()) {
      const warning=warningIds?.includes(id);
      const isHit = hoveredPanelId && id === hoveredPanelId;
      if(warning && !entry.outline) {
        entry.outline=new THREE.LineSegments(new THREE.EdgesGeometry(entry.mesh.geometry),
          new THREE.LineBasicMaterial({color:0xff5326,depthTest:false,depthWrite:false,transparent:true}));
        entry.outline.renderOrder=12;
        entry.mesh.add(entry.outline);
      }
      if(entry.outline) entry.outline.visible=!!warning;
      for (const m of entry.mats) {
        m.emissive.setHex(warning ? 0xf43f22 : isHit ? 0x087f5b : 0x000000);
        m.emissiveIntensity = warning ? .8 : isHit ? 0.35 : 0;
      }
    }
    stateRef.current.invalidate?.();
  }, [hoveredPanelId, warningIds, showEdges, showLabels3D, dieline,materialKey,artworkDataUrl,innerArtworkDataUrl]);

  useEffect(() => {
    const { animNodes, rootWrapper } = stateRef.current;
    if (!rootWrapper || !dieline) return;
    applyFoldToNodes(animNodes, rootWrapper, dieline.uprightRotateX || 0, foldProgress);
    frameBox(stateRef.current, null, stateRef.current.follow);
    stateRef.current.invalidate?.();
  }, [foldProgress, dieline]);

  useEffect(() => {
    if (cameraPreset === 'free') return;
    stateRef.current.follow = true;
    frameBox(stateRef.current, cameraPreset);
  }, [cameraPreset, viewRevision]);

  useEffect(() => {
    stateRef.current.follow = true;
    frameBox(stateRef.current);
  }, [dieline]);

  // Hover raycast: throttled to 1 per frame, skipped while dragging (orbiting), and only
  // notifies the parent when the hovered panel actually changes (avoids re-rendering the whole studio).
  const hoverRef = useRef({ raf: 0, lastId: null, x: 0, y: 0, raycaster: new THREE.Raycaster(), mouse: new THREE.Vector2() });
  const handlePointerMove3D = (e) => {
    if (!onHoverPanel || e.buttons !== 0) return;
    const h = hoverRef.current;
    h.x = e.clientX;
    h.y = e.clientY;
    if (h.raf) return;
    h.raf = requestAnimationFrame(() => {
      h.raf = 0;
      const { camera, rootWrapper, renderer } = stateRef.current;
      if (!camera || !rootWrapper || !renderer) return;
      const rect = renderer.domElement.getBoundingClientRect();
      h.mouse.set(
        ((h.x - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((h.y - rect.top) / Math.max(1, rect.height)) * 2 + 1
      );
      h.raycaster.setFromCamera(h.mouse, camera);
      const hits = h.raycaster.intersectObjects(rootWrapper.children, true);
      const hitMesh = hits.find((hit) => hit.object?.userData?.panelId);
      const id = hitMesh ? hitMesh.object.userData.panelId : null;
      if (id !== h.lastId) {
        h.lastId = id;
        onHoverPanel(id);
      }
    });
  };

  const press=useRef(null);
  const pickFace=e=>{
    const down=press.current;
    press.current=null;
    if (!down || e.pointerId!==down.pointerId || Math.hypot(e.clientX-down.x,e.clientY-down.y)>5) return;
    const {renderer,camera,panelMeshMap}=stateRef.current;
    if (!renderer) return;
    const r=renderer.domElement.getBoundingClientRect();
    const ray=new THREE.Raycaster();
    ray.setFromCamera({x:2*(e.clientX-r.left)/r.width-1,y:1-2*(e.clientY-r.top)/r.height},camera);
    const hit=ray.intersectObjects(Array.from(panelMeshMap.values(),p=>p.mesh),false)[0];
    if(hit) onPick(hit.object.userData.panelId);
  };

  if (unavailable) return (
    <div className="absolute inset-0 flex items-center justify-center p-8 text-center" role="alert">
      Không mở được WebGL 2. Hãy bật tăng tốc đồ họa và tải lại, hoặc xem Khuôn 2D.
    </div>
  );
  return (
    <div
      ref={mountRef}
      onPointerDown={e=>{press.current=e.button===0 && e.isPrimary ? {pointerId:e.pointerId,x:e.clientX,y:e.clientY} : null;}}
      onPointerUp={pickFace}
      onPointerCancel={()=>{press.current=null;}}
      onPointerMove={handlePointerMove3D}
      onPointerLeave={() => {
        cancelAnimationFrame(hoverRef.current.raf);
        hoverRef.current.raf = 0;
        if (hoverRef.current.lastId !== null) {
          hoverRef.current.lastId = null;
          onHoverPanel?.(null);
        }
      }}
      className="absolute inset-0 overflow-hidden cursor-grab active:cursor-grabbing"
    />
  );
});

export default memo(Box3DViewer);

function disposeObject3D(root) {
  if (!root) return;
  const textures = new Set();
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      if (m.map) textures.add(m.map);
      m.dispose();
    }
  });
  for (const t of textures) t.dispose();
}

function applyFoldToNodes(animNodes, wrapper, uprightRotateX, foldProgress) {
  const t = Math.max(0, Math.min(1, foldProgress));
  for (const item of animNodes) {
    const [start, end] = item.window;
    const localT = Math.max(0, Math.min(1, (t - start) / Math.max(0.001, end - start)));
    const eased = localT * localT * (3 - 2 * localT);
    item.pivot.quaternion.setFromAxisAngle(item.axis, item.targetRad * eased);
    if (item.inset) item.pivot.children[0].position.y = -item.inset * eased;
  }
  wrapper.rotation.x = -uprightRotateX * Math.min(1, t * 1.15);
}
