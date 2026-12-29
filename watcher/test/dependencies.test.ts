import { expect, it } from "vitest";
import { DEFAULT_DEPENDENCIES, defaultDependencies, programDataAddress } from "../src/dependencies.js";

it("E14: ProgramData of Vector matches the address read on chain (28/12/2026)", async () => {
  expect(await programDataAddress(DEFAULT_DEPENDENCIES[0].program)).toBe("8M3xNKswEPxY2CBy1ifzLLUpbjwe68AK3TcQ8rQ35jo6");
});

it("E14: default dependencies go to every distinct guardian contact", async () => {
  const contacts = [
    { channel: "telegram" as const, destination: "a" },
    { channel: "telegram" as const, destination: "a" },
    { channel: "discord" as const, destination: "b" },
  ];
  const dependencies = await defaultDependencies(contacts);
  expect(dependencies.map((d) => d.program)).toEqual(DEFAULT_DEPENDENCIES.map((d) => d.program));
  expect(dependencies[0].contacts).toHaveLength(2);
});
