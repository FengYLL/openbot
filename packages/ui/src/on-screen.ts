type OnScreenListener = (onScreen: boolean) => void;

const NEAR_SCREEN_MARGIN = "1000px";

const observeVisible = screenObserver({});
const observeNear = screenObserver({ rootMargin: NEAR_SCREEN_MARGIN, scrollMargin: NEAR_SCREEN_MARGIN });

export function observeOnScreen(element: Element, onChange: OnScreenListener): () => void {
  return observeVisible(element, onChange);
}

export function observeNearScreen(element: Element, onChange: OnScreenListener): () => void {
  return observeNear(element, onChange);
}

function screenObserver(options: IntersectionObserverInit) {
  const listeners = new WeakMap<Element, OnScreenListener>();
  let observer: IntersectionObserver | undefined;
  return (element: Element, onChange: OnScreenListener): (() => void) => {
    if (typeof IntersectionObserver === "undefined") return () => {};
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    }, options);
    listeners.set(element, onChange);
    observer.observe(element);
    return () => {
      observer?.unobserve(element);
      listeners.delete(element);
    };
  };
}
