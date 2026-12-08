/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { renderAriaSnapshotAsYaml } from '@isomorphic/ariaSnapshotRenderer';

import type { AriaNodeJSON, AriaSnapshotJSON } from '@isomorphic/ariaSnapshot';

type Child = AriaNodeJSON | string;

const kMaxAlignmentSize = 1_000_000;

// Returns the changed snapshot lines with a '+' or '-' marker, under their unchanged ancestors.
// Returns no lines when the snapshots are equal.
export function diffAriaSnapshots(before: AriaSnapshotJSON, after: AriaSnapshotJSON): string[] {
  const serialized = new Map<Child, string>();
  const serialize = (child: Child) => {
    let result = serialized.get(child);
    if (result === undefined) {
      result = JSON.stringify(child);
      serialized.set(child, result);
    }
    return result;
  };
  // A ref stays with its element, so two nodes with the same ref are the same element.
  const identity = (child: Child) => typeof child !== 'string' && child.ref ? child.ref : serialize(child);

  const diffChildren = (before: Child[], after: Child[], depth: number): string[] => {
    const lines: string[] = [];
    let skippedUnchanged = false;
    for (const [a, b] of align(before, after, identity)) {
      if (a !== undefined && b !== undefined && serialize(a) === serialize(b)) {
        skippedUnchanged = true;
        continue;
      }
      // Without this line, an added node looks like it directly follows the previous line.
      if (a === undefined && skippedUnchanged)
        lines.push('  ' + '  '.repeat(depth) + '...');
      skippedUnchanged = false;
      if (a === undefined) {
        lines.push(...subtreeLines(b!, depth, '+ '));
      } else if (b === undefined) {
        lines.push(...subtreeLines(a, depth, '- '));
      } else {
        const nodeA = a as AriaNodeJSON;
        const nodeB = b as AriaNodeJSON;
        const headerA = headerLines(nodeA, depth);
        const headerB = headerLines(nodeB, depth);
        if (headerA.join('\n') === headerB.join('\n'))
          lines.push(...headerB.map(line => '  ' + line));
        else
          lines.push(...headerA.map(line => '- ' + line), ...headerB.map(line => '+ ' + line));
        lines.push(...diffChildren(nodeA.children ?? [], nodeB.children ?? [], depth + 1));
      }
    }
    return lines;
  };

  return diffChildren(before, after, 0);
}

function subtreeLines(child: Child, depth: number, marker: string): string[] {
  const text = renderAriaSnapshotAsYaml([typeof child === 'string' ? { role: 'text', text: child } : child]);
  return text ? text.split('\n').map(line => marker + '  '.repeat(depth) + line) : [];
}

function headerLines(node: AriaNodeJSON, depth: number): string[] {
  if (!node.children?.length)
    return subtreeLines(node, depth, '');
  return subtreeLines({ ...node, children: ['children'] }, depth, '').slice(0, -1);
}

function align<T>(before: T[], after: T[], identity: (item: T) => string): [T | undefined, T | undefined][] {
  const a = before.map(identity);
  const b = after.map(identity);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start])
    ++start;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    --endA;
    --endB;
  }

  const result: [T | undefined, T | undefined][] = [];
  for (let i = 0; i < start; ++i)
    result.push([before[i], after[i]]);

  const n = endA - start;
  const m = endB - start;
  let i = 0;
  let j = 0;
  if (n * m <= kMaxAlignmentSize) {
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let x = n - 1; x >= 0; --x) {
      for (let y = m - 1; y >= 0; --y)
        lcs[x][y] = a[start + x] === b[start + y] ? lcs[x + 1][y + 1] + 1 : Math.max(lcs[x + 1][y], lcs[x][y + 1]);
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j])
        result.push([before[start + i++], after[start + j++]]);
      else if (lcs[i + 1][j] >= lcs[i][j + 1])
        result.push([before[start + i++], undefined]);
      else
        result.push([undefined, after[start + j++]]);
    }
  }
  while (i < n)
    result.push([before[start + i++], undefined]);
  while (j < m)
    result.push([undefined, after[start + j++]]);

  for (let x = endA, y = endB; x < a.length; ++x, ++y)
    result.push([before[x], after[y]]);
  return result;
}
