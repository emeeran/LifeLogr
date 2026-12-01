import { defineAsyncComponent, type Component } from 'vue'

/**
 * `defineAsyncComponent` with a short retry: a failed chunk fetch (transient
 * I/O hiccup, backend restarting mid-request) is retried up to `retries` times
 * with a growing delay before the error surfaces, instead of leaving the
 * component unrendered for the rest of the session.
 */
export function lazyComponent(
  loader: () => Promise<Component | { default: Component }>,
  retries = 3,
): Component {
  return defineAsyncComponent({
    loader,
    onError(_err, retry, fail, attempts) {
      if (attempts <= retries) setTimeout(retry, 200 * attempts)
      else fail()
    },
  })
}
