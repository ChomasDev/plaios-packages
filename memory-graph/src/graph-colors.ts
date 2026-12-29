import { useEffect, useState } from "react";

export interface GraphColors {
  /** The chosen node and its links. */
  accent: string;
  text: string;
  background: string;
  link: string;
}

/** The page's theme as plain colors, because a canvas cannot read CSS variables. Follows light and dark. */
export function useGraphColors(): GraphColors {
  const [colors, setColors] = useState(readColors);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      const next = readColors();
      setColors((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    });
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });

    return () => observer.disconnect();
  }, []);

  return colors;
}

/** Whether the person asked the system for less motion. */
export function prefersCalm(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readColors(): GraphColors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;

  return {
    accent: read("--primary", "#00696b"),
    text: read("--foreground", "#16201f"),
    background: read("--background", "#ffffff"),
    link: "#7d8786",
  };
}
