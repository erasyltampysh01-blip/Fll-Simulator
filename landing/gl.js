// Soft forest-aurora background: domain-warped noise, lime glow that follows the pointer.
(() => {
  const cv = document.getElementById("gl");
  if (!cv || matchMedia("(prefers-reduced-motion: reduce)").matches) { cv && cv.remove(); return; }
  const gl = cv.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) { cv.remove(); return; }

  const vs = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const fs = `precision mediump float;
uniform vec2 r;uniform float t;uniform vec2 m;uniform float s;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p*=2.03;a*=.5;}return v;}
void main(){
  vec2 uv=gl_FragCoord.xy/r;
  float asp=r.x/r.y;
  vec2 p=vec2(uv.x*asp,uv.y+s*.00035)*1.5;
  vec2 q=vec2(fbm(p+t*.035),fbm(p+vec2(5.2,1.3)-t*.028));
  float f=fbm(p+2.2*q+t*.02);
  vec3 base=vec3(.043,.071,.056);
  vec3 col=mix(base,vec3(.066,.150,.105),smoothstep(.28,.82,f));
  col+=vec3(.30,.52,.10)*.07*smoothstep(.62,.92,f);
  vec2 d=(uv-m)*vec2(asp,1.);
  col+=vec3(.42,.72,.16)*.085*exp(-dot(d,d)*7.);
  float v=smoothstep(1.15,.25,length((uv-.5)*vec2(1.,.9)));
  col*=.55+.45*v;
  gl_FragColor=vec4(col,1.);
}`;
  const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { cv.remove(); return; }
  gl.useProgram(pr);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(pr, n);
  const uR = U("r"), uT = U("t"), uM = U("m"), uS = U("s");

  const scale = matchMedia("(max-width:900px)").matches ? 0.35 : 0.5;
  const resize = () => {
    cv.width = Math.max(2, Math.round(innerWidth * scale));
    cv.height = Math.max(2, Math.round(innerHeight * scale));
    gl.viewport(0, 0, cv.width, cv.height);
  };
  resize();
  addEventListener("resize", resize);

  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  addEventListener("pointermove", (e) => { mouse.tx = e.clientX / innerWidth; mouse.ty = 1 - e.clientY / innerHeight; });

  let run = true, t0 = performance.now();
  document.addEventListener("visibilitychange", () => (run = !document.hidden));
  const frame = (now) => {
    requestAnimationFrame(frame);
    if (!run) return;
    mouse.x += (mouse.tx - mouse.x) * 0.05;
    mouse.y += (mouse.ty - mouse.y) * 0.05;
    gl.uniform2f(uR, cv.width, cv.height);
    gl.uniform1f(uT, (now - t0) / 1000);
    gl.uniform2f(uM, mouse.x, mouse.y);
    gl.uniform1f(uS, window.scrollY || 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  requestAnimationFrame(frame);
})();
