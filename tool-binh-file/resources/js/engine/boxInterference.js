import { Box3, ShapeUtils, Vector2, Vector3 } from 'three';

// Partition even concave flaps into convex triangular prisms in their hinge frames.
export function paperPrisms(polygon, thickness) {
  return ShapeUtils.triangulateShape(polygon.map(([x,z])=>new Vector2(x,z)),[]).map(indices =>
    [-1,1].flatMap(side => indices.map(i => new Vector3(polygon[i][0],side*thickness/2,polygon[i][1]))));
}

function transform(vertices, matrix) {
  const points = vertices.map(v=>v.clone().applyMatrix4(matrix));
  const edges = [0,1,2].map(i=>points[(i+1)%3].clone().sub(points[i]).normalize());
  const normal = points[3].clone().sub(points[0]).normalize();
  return {points, edges:[...edges,normal], normals:[normal,...edges.map(e=>e.clone().cross(normal))],
    bounds:new Box3().setFromPoints(points)};
}

// Separating axis test. Contact alone is normal where two folds meet.
export function intersectsPaper(a,b,tolerance=.04) {
  if (!a.bounds.intersectsBox(b.bounds)) return false;
  function separated(axis) {
    if (axis.lengthSq()<1e-12) return false;
    axis.normalize();
    let loA=Infinity,hiA=-Infinity,loB=Infinity,hiB=-Infinity;
    for (const p of a.points) {const v=p.dot(axis);loA=Math.min(loA,v);hiA=Math.max(hiA,v);}
    for (const p of b.points) {const v=p.dot(axis);loB=Math.min(loB,v);hiB=Math.max(hiB,v);}
    return Math.min(hiA,hiB)-Math.max(loA,loB)<=tolerance;
  }
  if (a.normals.some(separated) || b.normals.some(separated)) return false;
  return !a.edges.some(e=>b.edges.some(f=>separated(new Vector3().crossVectors(e,f))));
}

export function checkFlaps(panels) {
  const parts = [];
  const flap = id=>/^(dust-|tab-|glue-|bottom-(front|back)$)|-(tuck|lid)$/.test(id);
  for (const [id,entry] of panels) {
    if (!flap(id)) continue;
    const prisms = entry.prisms.map(points=>transform(points,entry.mesh.matrixWorld));
    parts.push({id,prisms,parent:entry.parent,bounds:prisms.reduce((box,p)=>box.union(p.bounds),new Box3())});
  }
  const hits=[];
  for(let i=0;i<parts.length;i++) {
    const a=parts[i];
    for(const b of parts.slice(i+1)) {
      if (a.parent===b.id || b.parent===a.id) continue;
      if (!a.bounds.intersectsBox(b.bounds)) continue;
      if (a.prisms.some(s=>b.prisms.some(t=>intersectsPaper(s,t)))) hits.push([a.id,b.id]);
    }
  }
  return hits;
}
