import { describe, it, expect } from "vitest";
import { v, add, sub, scale, length, normalize } from "./vector";

describe("vector utilities", () => {
    it("creates and adds vectors", () => {
        const a = v(1, 2);
        const b = v(3, 4);
        const c = add(a, b);
        expect(c.x).toBe(4);
        expect(c.y).toBe(6);
    });

    it("subtracts vectors", () => {
        const a = v(5, 5);
        const b = v(2, 3);
        const c = sub(a, b);
        expect(c.x).toBe(3);
        expect(c.y).toBe(2);
    });

    it("scales and computes length/normalize", () => {
        const a = v(3, 4);
        expect(length(a)).toBe(5);
        const s = scale(a, 2);
        expect(s.x).toBe(6);
        expect(s.y).toBe(8);

        const n = normalize(a);
        expect(n.x).toBeCloseTo(3 / 5, 6);
        expect(n.y).toBeCloseTo(4 / 5, 6);
    });
});
