// Loader de Astro para las noticias del CMS (https://cms.dragonrcnc.com).
// Se ejecuta en el build: descarga las noticias de la API y las guarda como una colección,
// así la API Key nunca llega al navegador.
//
// Variables de entorno (en local, en el archivo .env; en GitHub, como secrets):
//   CMS_API_KEY  → API Key del sitio en el CMS (obligatoria)
//   CMS_API_URL  → opcional, por defecto https://cms.dragonrcnc.com/api/v2/noticias
//
// Si falta la clave, el CMS falla o la respuesta no es válida, el build FALLA a propósito: así no se
// despliega y sigue en línea la versión anterior. Una lista vacía con respuesta 200 sí es válida.
import type { Loader } from 'astro/loaders';
import { loadEnv } from 'vite';

// Noticia tal como la devuelve la API v2 del CMS
interface CmsPost {
  id: string | number;
  slug: string;
  url: string | null;
  title: string;
  description: string | null;
  content: string | null;
  image: { url: string; alt: string | null } | null;
  publishedAt: string | null;
  updatedAt: string | null;
  author: string | null;
  jsonLd: Record<string, unknown> | null;
}
// Tipado mínimo de process (el proyecto no incluye @types/node)
declare const process: { env: Record<string, string | undefined>; cwd(): string };

const env = { ...loadEnv(process.env.NODE_ENV ?? 'production', process.cwd(), 'CMS_'), ...process.env };

// Texto plano a partir del HTML (para el resumen): quita etiquetas y decodifica entidades como &nbsp;
const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&([a-z]+);/gi, (m, name) => ({ aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', uuml: 'ü', iexcl: '¡', iquest: '¿', laquo: '«', raquo: '»', ordf: 'ª', ordm: 'º', euro: '€', hellip: '…', mdash: '—', ndash: '–' })[name as string] ?? m);
const stripHtml = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// El contenido puede venir en HTML o en texto plano: el texto plano se convierte en párrafos.
const toHtml = (content: string) =>
  /<\/?(p|h[1-6]|ul|ol|li|br|img|a|strong|em|div|blockquote)\b/i.test(content)
    ? content
    : content
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, '<br />')}</p>`)
        .join('\n');

// Quita scripts, iframes y atributos on* por si el contenido incluye HTML pegado de otras webs.
const sanitize = (html: string) =>
  html
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');

export function cmsLoader(): Loader {
  return {
    name: 'cms-noticias',
    load: async ({ store, logger, parseData, generateDigest, config }) => {
      const apiUrl = env.CMS_API_URL || 'https://cms.dragonrcnc.com/api/v2/noticias';
      const apiKey = env.CMS_API_KEY;

      if (!apiKey) throw new Error('CMS_API_KEY no está definida: no se pueden cargar las noticias del CMS.');

      const res = await fetch(apiUrl, {
        headers: { 'X-API-KEY': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`El CMS ha respondido HTTP ${res.status} al pedir las noticias.`);
      const posts = (await res.json()) as CmsPost[];
      if (!Array.isArray(posts)) throw new Error('El CMS no ha devuelto una lista de noticias.');

      store.clear();
      for (const post of posts) {
        const { slug, title } = post;
        if (!slug || !title) throw new Error(`La noticia ${post.id} del CMS no tiene slug o título.`);
        if (store.has(slug)) throw new Error(`El CMS ha devuelto dos noticias con el slug "${slug}".`);

        // El sitemap del CMS usa post.url: tiene que ser exactamente la dirección real de la página.
        const pageUrl = new URL(`/actualidad/${slug}/`, config.site).href;
        if (post.url !== pageUrl) {
          logger.warn(`URL incorrecta en el CMS para "${slug}": ${post.url ?? 'sin configurar'} (debe ser ${pageUrl}).`);
        }

        const html = sanitize(toHtml(post.content ?? ''));
        const data = await parseData({
          id: slug,
          data: {
            title,
            description: post.description || stripHtml(html).slice(0, 220),
            date: post.publishedAt,
            updated: post.updatedAt,
            author: post.author || undefined,
            image: post.image?.url,
            imageAlt: post.image?.alt || title,
            jsonLd: post.jsonLd ?? undefined,
          },
        });
        store.set({ id: slug, data, rendered: { html }, digest: generateDigest({ ...post }) });
      }
      logger.info(`${posts.length} noticia(s) cargada(s) del CMS.`);
    },
  };
}
