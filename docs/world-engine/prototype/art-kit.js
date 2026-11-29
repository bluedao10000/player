import * as T from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

export function atmosphere(scene) {
  const geometry = new T.SphereGeometry(255, 32, 16);
  const material = new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false,
    uniforms: {
      horizon: { value: new T.Color() }, dome: { value: new T.Color() },
      linen: { value: new T.Color('#f3e7c9') }, motion: { value: 0 },
    },
    vertexShader: `varying vec3 vSky;
      void main() {
        vSky = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec3 vSky;
      uniform vec3 horizon, dome, linen;
      uniform float motion;
      void main() {
        vec3 dir = normalize(vSky);
        float y = max(dir.y,0.);
        vec3 grad = mix(horizon,dome,smoothstep(0.,.66,y));
        // Long, soft brush marks in the upper air; no photograph or changing noise.
        float ridge = sin(dir.x*5.5+dir.z*3.9+motion*.13);
        float band = .32*sin(dir.y*55.+ridge*2.1)+.27*sin(dir.y*91.+ridge)+.39*sin(dir.y*26.+dir.x*3.);
        float cloud = smoothstep(.54,.86,band)*smoothstep(.03,.13,y)*(1.-smoothstep(.35,.58,y));
        grad = mix(grad,linen,cloud*.32);
        gl_FragColor = vec4(grad,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new T.Mesh(geometry, material);
  sky.renderOrder = -10;
  // Follow the active camera, including the mirrored camera, without moving geometry.
  sky.frustumCulled = false;
  sky.onBeforeRender = (_renderer,_scene,camera) => {
    sky.matrixWorld.copyPosition(camera.matrixWorld);
  };
  scene.add(sky);
  return {
    tune(horizon,dome) { material.uniforms.horizon.value.copy(horizon); material.uniforms.dome.value.set(dome); },
    drift(time) { material.uniforms.motion.value=time; },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}

export function waterway(scene, height, riverX, riverW, reflect) {
  const positions = [], uv = [], indices = [];
  const columns = 8;
  for (let z = -53; z <= 68; z++) {
    for (let i = 0; i <= columns; i++) {
      const u = i / columns, x = riverX(z) + (2*u-1) * (riverW(z)+.025);
      positions.push(x, -z, 0);
      uv.push(u, z);
      if (i < columns && z < 68) {
        const a = (z+53)*(columns+1)+i, b = a+columns+1;
        indices.push(a, b, a+1, a+1, b, b+1);
      }
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const shader = {
    name: reflect ? 'RiverMirror' : 'RiverWash',
    uniforms: {
      color: { value: new T.Color('#418b80') }, tDiffuse: { value: null }, textureMatrix: { value: new T.Matrix4() },
      deep: { value: new T.Color('#143f49') }, gleam: { value: new T.Color('#adceb3') },
      sky: { value: new T.Color('#afcfc6') }, fogNear: { value: 40 }, fogFar: { value: 160 }, motion: { value: 0 },
    },
    vertexShader: `
      varying vec2 vRiver;
      varying vec3 vSurface;
      varying float vDepth;
      ${reflect ? 'uniform mat4 textureMatrix; varying vec4 vMirror;' : ''}
      void main() {
        vRiver = uv;
        vSurface = (modelMatrix * vec4(position,1.)).xyz;
        vec4 view = modelViewMatrix * vec4(position,1.);
        vDepth = -view.z;
        ${reflect ? 'vMirror = textureMatrix * vec4(position,1.);' : ''}
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform vec3 color, deep, gleam, sky;
      uniform float fogNear, fogFar, motion;
      varying vec2 vRiver;
      varying vec3 vSurface;
      varying float vDepth;
      ${reflect ? 'uniform sampler2D tDiffuse; varying vec4 vMirror;' : ''}
      void main() {
        float u = abs(vRiver.x*2.-1.), z = vRiver.y;
        float x = vSurface.x;
        float ripple = sin(z*6.3 + sin(x*1.7)*1.4 + .46*sin(z*1.31) - motion*1.8);
        float flow = cos(z*3.7 - x*1.1 + .9*sin(x*.54+z*.22) - motion*.47);
        float footprint = fwidth(z)*4.5+fwidth(x)*1.5;
        float band = smoothstep(.70,.97,ripple*.62+flow*.38)*(1.-smoothstep(.23,1.5,footprint));
        float fresnel = pow(1.-abs(normalize(cameraPosition-vSurface).y),3.0);
        vec3 bed = mix(deep,color,smoothstep(.25,.99,u));
        ${reflect ? `
          vec2 tex = vMirror.xy / vMirror.w;
          tex += vec2(.0011*flow,.0014*ripple)*(1.-smoothstep(.30,1.5,footprint));
          vec3 mirror = texture2D(tDiffuse,clamp(tex,0.003,.997)).rgb;
        ` : `
          float wash = .5+.23*sin(z*.42+2.*u)+.15*sin(z*.93+4.*u)+.07*flow;
          vec3 mirror = mix(deep,sky,wash);
        `}
        vec3 water = mix(bed,mirror*vec3(.73,.86,.82),(.25+.53*fresnel)*(1.-.35*u));
        water = mix(water,gleam,band*(.075+.08*fresnel));
        water = mix(water,sky,smoothstep(fogNear,fogFar,vDepth));
        gl_FragColor = vec4(water,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  };
  const mesh = reflect ? new Reflector(geometry, {
    shader, color: '#418b80', textureWidth: 640, textureHeight: 384, multisample: 0, clipBias: .001,
  }) : new T.Mesh(geometry, new T.ShaderMaterial(shader));
  mesh.rotation.x = -Math.PI/2;
  mesh.position.y = height + .078;
  // Decorative water never competes with the semantic ray targets.
  mesh.raycast = () => {};
  scene.add(mesh);
  return {
    tune(horizon, near, far) {
      const u = mesh.material.uniforms;
      u.sky.value.copy(horizon); u.fogNear.value = near; u.fogFar.value = far;
    },
    drift(time) { mesh.material.uniforms.motion.value=time; },
    dispose() { geometry.dispose(); if (reflect) mesh.dispose(); else mesh.material.dispose(); },
  };
}
