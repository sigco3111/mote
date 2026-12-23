#!/usr/bin/env node
/** Names of graphics cards as browsers tell them:  node tools/scripts/card-test.mjs */
import { classOf, kindOf } from '../../src/perf/card.ts';
const A = (v, n) => `ANGLE (${v}, ${n} (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)`;
const all = {
  card: [A('NVIDIA', 'NVIDIA GeForce RTX 4060 Ti'), A('NVIDIA', 'NVIDIA GeForce MX150'), A('AMD', 'AMD Radeon RX 6600'), A('AMD', 'AMD Radeon RX 6600M'), A('AMD', 'Radeon RX 580 Series'), A('AMD', 'AMD Radeon RX 7900 XTX'), A('AMD', 'AMD Radeon RX 5700 XT'), A('AMD', 'Radeon RX Vega 56'), A('AMD', 'AMD Radeon R9 200 Series'), A('AMD', 'AMD Radeon Pro 5500M'),
    A('Intel', 'Intel(R) Arc(TM) A770 Graphics'), A('Intel', 'Intel(R) Arc(TM) B580 Graphics'), 'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar', 'NVIDIA GeForce RTX 3080/PCIe/SSE2'],
  middle: [A('AMD', 'AMD Radeon 780M Graphics'), A('AMD', 'AMD Radeon(TM) 680M'), A('AMD', 'AMD Radeon(TM) 890M Graphics'), A('Intel', 'Intel(R) Arc(TM) Graphics'), A('Intel', 'Intel(R) Arc(TM) 140V GPU (16GB)'), 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'Apple GPU', 'Adreno (TM) 740', A('Qualcomm', 'Qualcomm(R) Adreno(TM) X1-85 GPU'), 'Mali-G715'],
  chip: [A('Intel', 'Intel(R) UHD Graphics 630'), A('Intel', 'Intel(R) HD Graphics 4000'), A('Intel', 'Intel(R) Iris(R) Xe Graphics'), A('Intel', 'Intel(R) Iris(TM) Plus Graphics 640'), A('AMD', 'AMD Radeon(TM) Graphics'), A('AMD', 'AMD Radeon(TM) Vega 8 Graphics'), A('AMD', 'AMD Radeon(TM) RX Vega 11 Graphics'), A('AMD', 'AMD Radeon(TM) R5 Graphics'), A('AMD', 'AMD Radeon Vega 3 Graphics'),
    'ANGLE (Intel, Intel(R) HD Graphics 400 Direct3D11 vs_5_0 ps_5_0), or similar', 'Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'Adreno (TM) 610', 'Mali-G52'],
  soft: ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', A('Microsoft', 'Microsoft Basic Render Driver'), 'llvmpipe (LLVM 15.0.7, 256 bits)'],
  unknown: ['', 'WebKit WebGL', 'ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar', A('AMD', 'AMD Radeon 530')],
};
let bad = 0, n = 0; for (const [kind, names] of Object.entries(all)) for (const x of names) { n++; const got = kindOf(x); if (got !== kind) { bad++; console.log(`FAIL  ${x}: ${got}, not ${kind}`); } }
const cls = [['card', 30, 'strong'], ['chip', 0, 'weak'], ['chip', 12, 'weak'], ['chip', 5, 'middle'], ['chip', 1.4, 'middle'], ['unknown', 0, 'strong'], ['unknown', 5, 'strong'], ['unknown', 20, 'weak'], ['middle', 5, 'middle'], ['middle', 14, 'weak'], ['soft', 2, 'weak']];
for (const [k, r, want] of cls) { n++; if (classOf(k, r) !== want) { bad++; console.log('FAIL ', k, r, classOf(k, r)); } }
console.log(bad ? `${bad} of ${n} wrong` : `PASS  ${n} names and measurements`); process.exit(bad ? 1 : 0);
