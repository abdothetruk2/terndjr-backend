import { useSiteSettings } from '../settings/SiteSettingsContext';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Heart, PackageX, Star, TrendingUp, Zap } from 'lucide-react';
import ProductImage from './ProductImage';
import { useWishlist } from '../context/WishlistContext';
import { formatPrice, getProductImages, getProductView, webpCopies } from '../utils/product';
import useLanguage from '../i18n/useLanguage';
import { formatNumber } from '../utils/format';

// Every card image is square with object-fit: cover, so all cards in a row
// have the same height (the photo fills the card width, cropped to a square)

// "€1,234.56" shown as "€1,234" + smaller ".56"; screen readers get the plain price
export function PriceTag({ value, className = '' }) {
  const text = formatPrice(value);
  // the decimal separator of the visitor's language ("." or ",")
  const sep = formatPrice(1.5).replace(/[^.,]/g, '').slice(-1) || '.';
  const dot = text.lastIndexOf(sep);
  return (
    <span className={`font-extrabold tracking-tight text-slate-950 ${className}`} dir="ltr">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {dot === -1 ? text : text.slice(0, dot)}
        {dot !== -1 && <span className="text-[0.62em] font-bold">{text.slice(dot)}</span>}
      </span>
    </span>
  );
}

// How wide a card photo is shown: two columns at every width
// Phones: two columns between 16 px page margins and a 12 px gap
const CARD_IMAGE_SIZES = '(max-width: 639px) calc(50vw - 24px), (min-width: 1536px) 700px, 50vw';

// The product's second photo, shown over the first while the card is hovered.
// Stays invisible until it has loaded, so there is never a grey flash.
// Tries the small WebP copies, then the original, then the supplier's copy.
function HoverPhoto({ photo }) {
  const copies = webpCopies(photo.src);
  const chain = [
    copies && { src: copies.src, srcSet: copies.srcSet },
    photo.src && { src: photo.src },
    photo.fallbackSrc && { src: photo.fallbackSrc },
  ].filter(Boolean);
  const [step, setStep] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const current = chain[step];
  if (!current) return null;
  return (
    <img
      key={current.src}
      src={current.src}
      srcSet={current.srcSet}
      sizes={current.srcSet ? CARD_IMAGE_SIZES : undefined}
      alt=""
      decoding="async"
      onLoad={() => setLoaded(true)}
      onError={() => setStep((s) => s + 1)}
      className={`absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity duration-500 motion-reduce:transition-none ${
        loaded ? 'group-hover:opacity-100' : ''
      }`}
    />
  );
}

export default function ProductCard({
  product,
  language,
  onToggleWishlist,
  priority = false,
}) {

  const { t, lang } = useLanguage();
  const wishlist = useWishlist();
  const { settings } = useSiteSettings();
  const o = settings.product; // card options from Admin > Appearance > Products
  const [pop, setPop] = useState(false);
  const [hovered, setHovered] = useState(false); // load the 2nd photo only once someone hovers
  const popTimer = useRef(null);

  useEffect(() => () => {
    clearTimeout(popTimer.current);
  }, []);

  if (!product) return null;

  const view = getProductView(product, language || lang);
  const { id, title, image, imageFallback, price, oldPrice, discount, rating, reviews, sold, brand, url } = view;
  const secondPhoto = getProductImages(product)[1];
  const saved = wishlist.has(id);
  const soldOut = !view.inStock;

  function handleWishlist() {
    if (onToggleWishlist) onToggleWishlist(product);
    else wishlist.toggle(product);
    setPop(true);
    clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => setPop(false), 250);
  }

  return (

    <article
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true); }}
      className="
        group relative flex flex-col overflow-hidden
        rounded-2xl border border-slate-200/80 bg-white
        shadow-[0_1px_2px_rgb(15_23_42/0.04)]
        transition-[translate,box-shadow,border-color] duration-300 ease-out
        hover:-translate-y-1 hover:border-primary-200
        hover:shadow-[0_22px_44px_-22px_rgb(78_13_108/0.38)]
        focus-within:border-primary-300
        motion-reduce:transition-none motion-reduce:hover:translate-y-0
      "
    >

      {/* IMAGE (square: matches the product photos, no layout shift) */}

      <div className="relative">

        <Link to={url} tabIndex={-1} aria-hidden="true" className="block">
          <ProductImage
            src={image}
            fallbackSrc={imageFallback}
            alt={title}
            priority={priority}
            sizes={CARD_IMAGE_SIZES}
            fit="cover"
            className="aspect-square"
            imgClassName={`transition-transform duration-500 ease-out group-hover:scale-[1.06] motion-reduce:transition-none motion-reduce:group-hover:scale-100 ${soldOut ? 'opacity-60' : ''}`}
          />
          {/* Second photo fades in on hover (mouse only; fetched on first hover) */}
          {o.cardHoverPhoto && secondPhoto && hovered && <HoverPhoto photo={secondPhoto} />}
        </Link>

        {/* Soft shade that rises on hover, so the badges stay readable */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-900/10 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100"
          aria-hidden="true"
        />

        {/* BADGES */}

        {((o.cardShowDiscount && discount > 0) || product.best_seller || product.flash_sale || product.isNew || soldOut) && (
          <div className="pointer-events-none absolute start-2.5 top-2.5 flex flex-col items-start gap-1.5">

            {soldOut && (
              <span className="inline-flex items-center gap-1 rounded-full bg-secondary/90 px-2.5 py-1 text-[11px] font-extrabold leading-none text-white shadow-sm">
                <PackageX className="h-3 w-3" aria-hidden="true" /> {t('product.soldOut')}
              </span>
            )}

            {product.best_seller && !soldOut && (
              <span className="inline-flex items-center gap-1 rounded-full bg-orange-600 px-2.5 py-1 text-[11px] font-extrabold leading-none text-white shadow-md shadow-black/15">
                <TrendingUp className="h-3 w-3" aria-hidden="true" /> {t('product.bestSeller')}
              </span>
            )}

            {o.cardShowDiscount && discount > 0 && !soldOut && (
              <span className="inline-flex items-center rounded-full bg-sale px-2.5 py-1 text-[11px] font-extrabold leading-none tracking-wide text-white shadow-md shadow-black/15">
                <bdi dir="ltr">−{discount}%</bdi>
              </span>
            )}

            {product.flash_sale && !soldOut && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2 py-1 text-[10px] font-extrabold uppercase leading-none tracking-wide text-amber-950 shadow-sm">
                <Zap className="h-3 w-3 fill-current" aria-hidden="true" /> {t('product.flash')}
              </span>
            )}

            {product.isNew && (
              <span className="badge-secondary rounded-full">{t('product.new')}</span>
            )}

          </div>
        )}

        {/* WISHLIST (above the stretched title link, so it stays clickable) */}

        <div className="absolute end-2.5 top-2.5 z-10 flex flex-col gap-2">
          {o.cardShowWishlist && (
          <button
            type="button"
            onClick={handleWishlist}
            aria-pressed={saved}
            aria-label={saved ? t('product.removeFromWishlistNamed', { name: title }) : t('product.saveToWishlistNamed', { name: title })}
            title={saved ? t('product.removeFromWishlist') : t('product.saveToWishlist')}
            className={`
              grid h-9 w-9 place-items-center rounded-full
              shadow-sm ring-1 backdrop-blur transition-all duration-200 active:scale-90
              focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500
              ${saved ? 'bg-rose-50 ring-rose-200' : 'bg-white/90 ring-slate-200/70 hover:bg-white hover:ring-rose-200'}
            `}
          >
            <Heart
              className={`h-4.5 w-4.5 transition-transform duration-200 ${pop ? 'scale-125' : 'scale-100'} ${
                saved ? 'fill-rose-500 text-rose-500' : 'text-slate-600'
              }`}
              aria-hidden="true"
            />
          </button>
          )}
        </div>

      </div>

      {/* DETAILS */}

      <div className="flex flex-1 flex-col p-3 sm:p-3.5">

        {o.cardShowBrand && brand && (
          <p className="truncate text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">
            {brand}
          </p>
        )}

        <h3 className="mt-1 text-start text-sm font-semibold leading-snug text-slate-800">
          {/* Stretched over the whole card: the image, title and price all link to the product */}
          <Link
            to={url}
            className="line-clamp-2 min-h-[2.5rem] transition-colors after:absolute after:inset-0 after:content-[''] hover:text-primary-600 focus-visible:underline focus-visible:outline-none"
          >
            <bdi>{title}</bdi>
          </Link>
        </h3>

        {/* RATING & SALES (only when there is data) */}

        {o.cardShowRating && (rating > 0 || reviews > 0 || sold > 0) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">

            {rating > 0 && (
              <span className="inline-flex items-center gap-0.5 font-bold text-slate-700">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                <span className="sr-only">{t('product.rated')}</span>
                {rating.toFixed(1)}
              </span>
            )}

            {reviews > 0 && <span>({t('product.reviewsCount', { count: reviews, formatted: formatNumber(reviews) })})</span>}

            {sold > 0 && <span>{rating > 0 || reviews > 0 ? '· ' : ''}{t('product.soldCount', { count: sold, formatted: formatNumber(sold) })}</span>}

          </div>
        )}

        {/* PRICE (pinned to the bottom so every card in a row lines up; no cart button on cards) */}

        <div className="mt-auto pt-3">

          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <PriceTag value={price} className="text-lg sm:text-xl" />
            {oldPrice > 0 && (
              <span className="text-xs font-medium text-slate-500 line-through">
                <span className="sr-only">{t('product.was')} </span>{formatPrice(oldPrice)}
              </span>
            )}
          </div>

          <div className="mt-0.5 flex min-h-4 flex-wrap items-center gap-x-2 text-[11px] font-bold">
            {oldPrice > 0 && <span className="text-emerald-700">{t('product.save', { amount: formatPrice(oldPrice - price) })}</span>}
            {view.lowStock && <span className="text-amber-700">{t('product.onlyLeft', { count: view.stock })}</span>}
          </div>

        </div>

      </div>

    </article>

  );

}

// Placeholder with the same layout as a product card (used while products load). One
// pulse for the whole card: every animated element costs the browser work of its own.
export function ProductCardSkeleton() {
  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col animate-pulse" aria-hidden="true">
      <div className="aspect-square bg-slate-200" />
      <div className="p-3 sm:p-3.5 flex-1 flex flex-col">
        <div className="h-2.5 w-1/3 rounded bg-slate-200" />
        <div className="mt-2 space-y-2">
          <div className="h-3.5 w-11/12 rounded bg-slate-200" />
          <div className="h-3.5 w-2/3 rounded bg-slate-200" />
        </div>
        <div className="mt-auto pt-3">
          <div className="h-6 w-20 rounded bg-slate-200" />
        </div>
      </div>
    </div>
  );
}
