import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { describe, expect, it } from 'vitest';

describe('packed MetaHuman geometry', () => {
  it.each(['BoxerA', 'BoxerB'])(
    '%s closes the neckline in the skinned pose and hides hands and feet',
    async (fighter) => {
      await MeshoptDecoder.ready;
      const io = new NodeIO()
        .registerExtensions(ALL_EXTENSIONS)
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
      const doc = await io.read(`public/models/fighters/${fighter}/fighter.gltf`);
      const surfaces = (name: string) => {
        for (const node of doc.getRoot().listNodes()) {
          const primitive = node
            .getMesh()
            ?.listPrimitives()
            .find((p) => p.getMaterial()?.getName() === name);
          if (primitive) return { primitive, bones: node.getSkin()!.listJoints() };
        }
        throw new Error(`Missing ${name}`);
      };
      const skinWeights = ({ primitive, bones }: ReturnType<typeof surfaces>, i: number) =>
        primitive
          .getAttribute('WEIGHTS_0')!
          .getElement(i, [])
          .flatMap((weight, slot) => {
            const joint = primitive.getAttribute('JOINTS_0')!.getElement(i, [])[slot]!;
            return weight ? [{ bone: bones[joint]!, weight }] : [];
          });
      const body = surfaces('body');
      const head = surfaces('head');
      const eyes = surfaces('eyes');
      expect(eyes.bones.map((bone) => bone.getName())).toEqual(
        expect.arrayContaining(['FACIAL_L_Eye', 'FACIAL_R_Eye']),
      );
      const face = doc
        .getRoot()
        .listMeshes()
        .find((mesh) => mesh.getExtras().targetNames);
      expect(face?.getExtras().targetNames).toEqual(
        expect.arrayContaining([
          'head_lod0_mesh__eye_blink_L',
          'head_lod0_mesh__eye_blink_R',
          'head_lod0_mesh__jaw_open',
        ]),
      );
      const positions = (s: ReturnType<typeof surfaces>) => s.primitive.getAttribute('POSITION')!;
      const signature = (s: ReturnType<typeof surfaces>, i: number) =>
        skinWeights(s, i)
          .map(({ bone, weight }) => `${bone.getName()}:${weight}`)
          .sort()
          .join();
      const bodyWeights = new Map(
        Array.from({ length: positions(body).getCount() }, (_, i) => [
          positions(body).getElement(i, []).join(),
          signature(body, i),
        ]),
      );
      let shared = 0;
      for (let i = 0; i < positions(head).getCount(); i++) {
        const matching = bodyWeights.get(positions(head).getElement(i, []).join());
        if (matching === undefined) continue;
        shared++;
        expect(signature(head, i)).toBe(matching);
        for (const target of head.primitive.listTargets()) {
          expect(target.getAttribute('POSITION')?.getElement(i, []) ?? [0, 0, 0]).toEqual([0, 0, 0]);
        }
      }
      expect(shared).toBeGreaterThan(0);

      const covered = Array.from({ length: positions(body).getCount() }, (_, i) => {
        let blend = 0;
        for (const { bone, weight } of skinWeights(body, i)) {
          for (let ancestor = bone.getParentNode(); ancestor; ancestor = ancestor.getParentNode()) {
            if (!/^hand_[lr]$/.test(ancestor.getName())) continue;
            blend += weight;
            break;
          }
        }
        return blend >= 0.82;
      });
      const indices = body.primitive.getIndices()!.getArray()!;
      let exposed = 0;
      for (let i = 0; i < indices.length; i += 3) {
        if (covered[indices[i]!] && covered[indices[i + 1]!] && covered[indices[i + 2]!]) exposed++;
      }
      expect(exposed).toBe(0);

      const insideBoot = Array.from(
        { length: positions(body).getCount() },
        (_, i) =>
          skinWeights(body, i).reduce(
            (blend, { bone, weight }) => (/^(foot|ball)_[lr]$/.test(bone.getName()) ? blend + weight : blend),
            0,
          ) >= 0.82,
      );
      let exposedFeet = 0;
      for (let i = 0; i < indices.length; i += 3) {
        if (insideBoot[indices[i]!] && insideBoot[indices[i + 1]!] && insideBoot[indices[i + 2]!]) {
          exposedFeet++;
        }
      }
      expect(exposedFeet).toBe(0);
    },
  );
});
