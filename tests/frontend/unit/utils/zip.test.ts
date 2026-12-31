import { describe, expect, it } from "vitest";
import { crc32, zip } from "../../../../flown/frontend/utils/zip";

const bytesOf = (text: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(text);

describe("crc32", () => {
  it("is the checksum every ZIP reader computes", () => {
    // The check value of CRC-32/ISO-HDLC
    expect(crc32(bytesOf("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe("zip", () => {
  it("stores every entry as it is, with a directory at the end", async () => {
    const entries = [
      { name: "a.jpg", bytes: bytesOf("first") },
      { name: "b.jpg", bytes: bytesOf("second one") },
    ];

    const blob = zip(entries);

    expect(blob.type).toBe("application/zip");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const text = new TextDecoder("latin1").decode(bytes);
    // A local header, the name and the bytes of each, in order
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(text.indexOf("a.jpgfirst")).toBe(30);
    expect(text).toContain("b.jpgsecond one");
    // Stored, not deflated
    expect(view.getUint16(8, true)).toBe(0);
    expect(view.getUint32(14, true)).toBe(crc32(entries[0]!.bytes));
    expect(view.getUint32(18, true)).toBe(5);
    expect(view.getUint32(22, true)).toBe(5);
    // The end record: two entries, and where their directory is
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 8, true)).toBe(2);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const directory = view.getUint32(end + 16, true);
    expect(view.getUint32(directory, true)).toBe(0x02014b50);
    expect(directory + view.getUint32(end + 12, true)).toBe(end);
    // The second entry's place, from its record in the directory
    const second = directory + 46 + "a.jpg".length;
    expect(view.getUint32(second, true)).toBe(0x02014b50);
    expect(view.getUint32(second + 42, true)).toBe(30 + "a.jpgfirst".length);
  });

  it("makes an archive of nothing", async () => {
    const bytes = new Uint8Array(await zip([]).arrayBuffer());
    expect(bytes.length).toBe(22);
  });
});
