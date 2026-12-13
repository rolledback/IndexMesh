import { DOMParser, XMLSerializer, onErrorStopParsing, type Element } from '@xmldom/xmldom';

export const newznab = 'http://www.newznab.com/DTD/2010/feeds/attributes/';

export function parseXml(body: Buffer | string): Element {
  const doc = new DOMParser({ onError: onErrorStopParsing }).parseFromString(
    body.toString(),
    'application/xml',
  );
  if (!doc.documentElement) throw new Error('Missing XML root');
  return doc.documentElement;
}

export function xml(root: Element) {
  return new XMLSerializer().serializeToString(root);
}

export function elements(parent: Element, name: string, ns: string | null = null) {
  return Array.from(parent.getElementsByTagNameNS(ns, name));
}

export function one(parent: Element, name: string, ns: string | null = null) {
  const matches = elements(parent, name, ns).filter((node) => node.parentNode === parent);
  if (matches.length !== 1) throw new Error(`Expected one ${name}, found ${matches.length}`);
  return matches[0];
}

export function setLink(item: Element, link: string) {
  one(item, 'link').textContent = link;
  one(item, 'enclosure').setAttribute('url', link);
}
