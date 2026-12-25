// Three.js（MIT）最小树摇入口：仅导出 3D 书脊档案阵列（spine-3d.js /
// spine-3d-textures.mjs）用到的类与常量，由 build-bridge.mjs 离线打包为
// www/vendor/three.js（ESM），避免引入整包与任何运行时网络依赖。
export {
  Scene,
  Color,
  Fog,
  Group,
  InstancedMesh,
  DynamicDrawUsage,
  Matrix4,
  Mesh,
  Object3D,
  PerspectiveCamera,
  WebGLRenderer,
  PCFShadowMap,
  ACESFilmicToneMapping,
  SRGBColorSpace,
  AmbientLight,
  HemisphereLight,
  DirectionalLight,
  BoxGeometry,
  PlaneGeometry,
  ExtrudeGeometry,
  Shape,
  MeshStandardMaterial,
  MeshBasicMaterial,
  ShadowMaterial,
  CanvasTexture,
  Texture,
  LinearMipmapLinearFilter,
  LinearFilter,
  ClampToEdgeWrapping,
  Raycaster,
  Vector2,
  Vector3,
  MathUtils
} from 'three'
export { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
