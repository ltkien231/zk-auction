import { expect } from "chai";
import { intToBits, bitsToInt, intToBitsMSB, pointToViem, viemToPoint, G_POINT, randomScalar } from "../utils";

describe("Math Utils", function () {
  describe("intToBits and bitsToInt (LSB-first)", function () {
    it("should convert integer to bits and back", function () {
      const n = 13; // binary: 1101
      const bits = intToBits(n, 4);
      expect(bits).to.deep.equal([1, 0, 1, 1]); // LSB first
      expect(bitsToInt(bits)).to.equal(n);
    });
  });

  describe("intToBitsMSB", function () {
    it("should produce MSB-first bit array", function () {
      expect(intToBitsMSB(13, 4)).to.deep.equal([1, 1, 0, 1]);
      expect(intToBitsMSB(8, 4)).to.deep.equal([1, 0, 0, 0]);
    });
  });

  describe("G1 point encode/decode roundtrip", function () {
    it("should encode and decode G_POINT", function () {
      const viem = pointToViem(G_POINT);
      const recovered = viemToPoint(viem);
      expect(recovered.equals(G_POINT)).to.be.true;
    });


    it("should encode and decode a random scalar multiplication", function () {
      const s = randomScalar();
      const p = G_POINT.multiply(s);
      const recovered = viemToPoint(pointToViem(p));
      expect(recovered.equals(p)).to.be.true;
    });
  });

});
