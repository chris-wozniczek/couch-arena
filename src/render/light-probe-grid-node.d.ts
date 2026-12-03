// three ships this addon without typings.
declare module 'three/addons/tsl/lighting/LightProbeGridNode.js' {
  import type { AnalyticLightNode, Light, UniformNode } from 'three/webgpu';

  export class LightProbeGridNode extends AnalyticLightNode<Light> {
    constructor(light?: Light | null);
    /** Irradiance multiplier (a float uniform upstream). */
    protected _intensity: UniformNode<unknown>;
    update(frame: unknown): boolean | undefined;
  }
}
