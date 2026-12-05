import { DEFAULT_MEASUREMENTS, DRESS_TYPES, DressCatalogItem, Measurement } from '../types';

export interface DressHierarchyNode {
  label: string;
  selectable: boolean;
  variants?: Array<{ label: string; value: string }>;
}

const VARIANT_PATTERN = /^(.+?)\s*\(([^)]+)\)\s*$/;

export function buildDressHierarchy(items: Array<DressCatalogItem | string>): DressHierarchyNode[] {
  const names = (items.length > 0 ? items : DRESS_TYPES)
    .map((item) => (typeof item === 'string' ? item : item.isActive !== false ? item.name : ''))
    .map((name) => name.trim())
    .filter(Boolean);

  const orderedNodes: DressHierarchyNode[] = [];
  const byParent = new Map<string, DressHierarchyNode>();

  for (const fullName of names) {
    const match = VARIANT_PATTERN.exec(fullName);
    if (!match) {
      const key = fullName.toLowerCase();
      let node = byParent.get(key);
      if (!node) {
        node = { label: fullName, selectable: true };
        byParent.set(key, node);
        orderedNodes.push(node);
      } else {
        node.selectable = true;
      }
      continue;
    }

    const parentLabel = match[1].trim();
    const variantLabel = match[2].trim();
    const key = parentLabel.toLowerCase();
    let node = byParent.get(key);
    if (!node) {
      node = {
        label: parentLabel,
        selectable: false,
        variants: [],
      };
      byParent.set(key, node);
      orderedNodes.push(node);
    }
    if (!node.variants) {
      node.variants = [];
    }
    if (!node.variants.some((v) => v.value.toLowerCase() === fullName.toLowerCase())) {
      node.variants.push({ label: variantLabel, value: fullName });
    }
  }

  return orderedNodes;
}

export function getDefaultMeasurementsForDress(dressType: string): Measurement[] {
  if (DEFAULT_MEASUREMENTS[dressType]) {
    return DEFAULT_MEASUREMENTS[dressType];
  }
  const normalized = dressType.replace(/\s*\(.*\)\s*/, '').trim().toLowerCase();
  const matchedKey = Object.keys(DEFAULT_MEASUREMENTS).find(
    (key) => key.replace(/\s*\(.*\)\s*/, '').trim().toLowerCase() === normalized,
  );
  if (matchedKey) {
    return DEFAULT_MEASUREMENTS[matchedKey];
  }
  return [];
}
