// Secret hash chains. For a chain of length L generated from secret x:
//   c[k] = sha256^k(x),  commit = c[L],  seed #i (1-based reveal order) = c[L - i]
// Revealing s_i proves sha256(s_i) == previous value, so the house can't swap seeds.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { sha256 } from "@noble/hashes/sha2";
import { DATA_DIR } from "./common";

interface ChainFile {
  stream: number;
  chainId: number;
  startIndex: string;
  len: number;
  secret: string; // hex — never share
  commit: string; // hex
}

export class HashChain {
  private nodes: Uint8Array[] = [];
  constructor(public file: ChainFile) {
    let cur: Uint8Array = Buffer.from(file.secret, "hex");
    this.nodes.push(cur);
    for (let k = 1; k <= file.len; k++) {
      cur = sha256(cur);
      this.nodes.push(cur);
    }
    if (Buffer.from(this.nodes[file.len]).toString("hex") !== file.commit) {
      throw new Error(`chain file for stream ${file.stream} is corrupt`);
    }
  }

  get commit(): Uint8Array {
    return this.nodes[this.file.len];
  }

  /** Seed bound to global index `idx`. */
  seedFor(idx: bigint): Uint8Array {
    const rel = Number(idx - BigInt(this.file.startIndex));
    if (rel < 0 || rel >= this.file.len) throw new Error(`index ${idx} outside chain`);
    return this.nodes[this.file.len - rel - 1];
  }

  static generate(stream: number, chainId: number, startIndex: bigint, len: number): HashChain {
    const secret = crypto.randomBytes(32);
    let cur: Uint8Array = secret;
    for (let k = 0; k < len; k++) cur = sha256(cur);
    return new HashChain({
      stream,
      chainId,
      startIndex: startIndex.toString(),
      len,
      secret: secret.toString("hex"),
      commit: Buffer.from(cur).toString("hex"),
    });
  }

  private static filePath(stream: number, chainId: number) {
    return path.join(DATA_DIR, `chain-${stream}-${chainId}.json`);
  }

  save() {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(HashChain.filePath(this.file.stream, this.file.chainId), JSON.stringify(this.file), {
      mode: 0o600,
    });
  }

  static load(stream: number, chainId: number): HashChain | null {
    const p = HashChain.filePath(stream, chainId);
    if (!fs.existsSync(p)) return null;
    return new HashChain(JSON.parse(fs.readFileSync(p, "utf8")));
  }
}
