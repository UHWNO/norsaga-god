#!/usr/bin/env python3
"""Build NorSaga's original low-poly sleigh and reindeer as glTF 2.0."""
import json
import math
import struct
from pathlib import Path

materials = [(0.65, 0.035, 0.06), (0.92, 0.62, 0.16), (0.17, 0.075, 0.035), (0.44, 0.23, 0.11), (0.96, 0.92, 0.82), (0.07, 0.09, 0.13), (0.16, 0.45, 0.2)]
triangles = [[] for _ in materials]

def box(center, size, color):
    x, y, z = center
    a, b, c = (v / 2 for v in size)
    points = [(x + i*a, y + j*b, z + k*c) for i,j,k in [(-1,-1,-1),(1,-1,-1),(1,1,-1),(-1,1,-1),(-1,-1,1),(1,-1,1),(1,1,1),(-1,1,1)]]
    for face in [(0,3,2,1),(4,5,6,7),(0,4,7,3),(1,2,6,5),(0,1,5,4),(3,7,6,2)]:
        for i in (face[0],face[1],face[2],face[0],face[2],face[3]):
            triangles[color].append(points[i])

def ellipsoid(center, size, color, rings=6, segments=10):
    def point(ring, j):
        angle = math.pi * ring / rings
        phase = 2 * math.pi * j / segments
        return (center[0] + size[0]*math.sin(angle)*math.cos(phase), center[1] + size[1]*math.cos(angle), center[2] + size[2]*math.sin(angle)*math.sin(phase))
    for i in range(rings):
        for j in range(segments):
            a,b,c,d = point(i,j),point(i+1,j),point(i+1,j+1),point(i,j+1)
            if i: triangles[color].extend((a,b,d))
            if i < rings-1: triangles[color].extend((b,c,d))

# Y up, +Z forward. The two rails, raised red seat and wrapped parcels.
box((0,.32,-2.7),(2.1,.32,3.1),0)
for x in (-1,1):
    box((x,.85,-2.6),(.17,.85,3.0),0)
    box((x,0,-2.5),(.16,.13,3.6),1)
    box((x,.19,-.84),(.16,.36,.18),1)
box((0,.9,-4.12),(2.1,1.0,.18),0)
box((0,.56,-2.15),(1.7,.24,.7),1)
# parcels and Santa; silhouette intentionally original.
for x,z,col in [(-.55,-3.45,6),(.5,-3.65,1),(0,-3.25,0)]:
    box((x,.95,z),(.65,.55,.65),col)
    box((x,1.24,z),(.1,.03,.67),4)
ellipsoid((0,1.05,-2.15),(.46,.52,.36),0)
ellipsoid((0,1.63,-2.03),(.28,.27,.25),4)
ellipsoid((0,1.84,-2.12),(.35,.17,.29),0)
ellipsoid((0,1.98,-2.23),(.09,.09,.09),4)
# Six reindeer, three teams with antlers, harness and a red nose on the lead.
for z in (0.2,2.25,4.3):
    for x in (-.82,.82):
        ellipsoid((x,.81,z),(.29,.35,.58),3)
        ellipsoid((x,1.08,z+.45),(.19,.34,.22),3)
        ellipsoid((x,1.31,z+.67),(.17,.22,.24),2)
        ellipsoid((x,1.27,z+.86),(.09,.1,.1),0 if z==4.3 and x<0 else 5)
        for dx in (-.18,.18):
            for dz in (-.30,.30):
                box((x+dx,.39,z+dz),(.085,.69,.09),2)
            box((x+dx,1.63,z+.54),(.06,.54,.06),1)
            box((x+dx,1.77,z+.54),(.25,.06,.06),1)
        box((x,.82,z),(.62,.1,.1),1)
        box((x,.78,z-.88),(.035,.035,1.0),2)

blob = bytearray()
views, accessors, primitives = [], [], []
for material, vertices in enumerate(triangles):
    if not vertices: continue
    offset=len(blob)
    for vertex in vertices: blob.extend(struct.pack('<fff',*vertex))
    views.append({'buffer':0,'byteOffset':offset,'byteLength':len(blob)-offset,'target':34962})
    accessors.append({'bufferView':len(views)-1,'componentType':5126,'count':len(vertices),'type':'VEC3','min':[min(v[i] for v in vertices) for i in range(3)],'max':[max(v[i] for v in vertices) for i in range(3)]})
    primitives.append({'attributes':{'POSITION':len(accessors)-1},'material':material,'mode':4})
model={'asset':{'version':'2.0','generator':'NorSaga original seasonal model'},'scene':0,'scenes':[{'nodes':[0]}],'nodes':[{'mesh':0}],'meshes':[{'primitives':primitives}],'materials':[{'pbrMetallicRoughness':{'baseColorFactor':[*c,1],'metallicFactor':.1,'roughnessFactor':.8},'doubleSided':True} for c in materials],'buffers':[{'byteLength':len(blob)}],'bufferViews':views,'accessors':accessors}
encoded=json.dumps(model,separators=(',',':')).encode()
encoded+=b' '*(-len(encoded)%4)
blob+=b'\0'*(-len(blob)%4)
output=struct.pack('<4sII',b'glTF',2,12+8+len(encoded)+8+len(blob))+struct.pack('<I4s',len(encoded),b'JSON')+encoded+struct.pack('<I4s',len(blob),b'BIN\0')+blob
path=Path(__file__).resolve().parent.parent/'public/norsaga/santa-sleigh.glb'
path.write_bytes(output)
print(f'{path}: {len(output)} bytes')
