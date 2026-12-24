import { TextureLoader } from "three";
import { GLTFLoader as BaseGLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export * from "three";
export { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
export { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
export { OutputPass } from "three/addons/postprocessing/OutputPass.js";
export { RenderPass } from "three/addons/postprocessing/RenderPass.js";
export { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
export { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

const DATA_ADDRESS = /^data:[^,]*;base64,/u;

function dataBytes(address) {
  const prefix = DATA_ADDRESS.exec(address)?.[0];
  if (!prefix) throw new Error("Load a model from ART, for example ART['fox.glb'].");
  return Uint8Array.from(atob(address.slice(prefix.length)), (letter) => letter.charCodeAt(0)).buffer;
}

export class GLTFLoader extends BaseGLTFLoader {
  constructor(manager) {
    super(manager);
    this.register((parser) => {
      parser.textureLoader = new TextureLoader(this.manager);
      return { name: "OPENBOT_image_textures" };
    });
  }

  load(address, onLoad, _onProgress, onError = console.error) {
    this.manager.itemStart(address);
    const loaded = (model) => {
      onLoad(model);
      this.manager.itemEnd(address);
    };
    const failed = (error) => {
      onError(error);
      this.manager.itemError(address);
      this.manager.itemEnd(address);
    };
    try {
      this.parse(dataBytes(address), "", loaded, failed);
    } catch (error) {
      failed(error);
    }
  }
}
