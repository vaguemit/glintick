import { register } from 'node:module';

register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, nextResolve) {
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[a-z0-9]+$/i.test(specifier)) {
        try {
          return await nextResolve(specifier + '.ts', context);
        } catch {}
      }
      return nextResolve(specifier, context);
    }
  `)}`,
  import.meta.url,
);
