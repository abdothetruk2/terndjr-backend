
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BadgePercent, ChevronLeft, ChevronRight, Package, ShieldCheck, ShoppingBag, Truck } from "lucide-react";


import useLanguage from "../i18n/useLanguage";
import { useSiteSettings, useStoreInfo } from "../settings/SiteSettingsContext";
import { getImageUrl, getText } from "../utils/product";
import { whatsappLink } from "./BrandIcons";

// The store's banner, laid out like its design (logo, badge, subtitle, then the products):
// clean pictures without words (public/hero-*.webp, made from the Gemini pictures in
// public/) with the logo, badge, subtitle and Shop buttons on top as real elements, so the
// texts follow the visitor's language (hero.badge, hero.subtitle, hero.shopNow,
// hero.browseOffers, changeable in Admin > Appearance > Texts).
//   Tablets and computers: the wide 3:1 picture, the words on its empty wall at the left,
//   sized with the banner (container units) so they keep the design's proportions.
//   Phones: the tall picture under the words, fading into the band they sit on.
// Under it, the feature strip as real buttons (hero.features.*).
// Size (Admin > Appearance > Banner), per device (phone <640px, tablet 640-1023,
// laptop 1024-1279, desktop 1280+): heights in px, widths in % of the page content
// (100% = full width). On phones heightMobile is the built-in banner's total height
// (text band + picture after the overlap); the other heights are picture heights
// (slide heights for custom slides). CSS variables --hero-h-m/-t/-l/-d and
// --hero-w-m/-t/-l/-d carry the values (see the default export at the bottom).
// Also used by the homepage outline in index.html: keep the pictures, srcset/sizes, the
// phone band's height (h-[176px]), the picture's overlap (-mt-[16%]) and the height
// classes the same there. The heights stay compact like Amazon's and Alibaba's
// heroes (not the pictures' natural 3:1 / portrait heights): the picture is cropped
// with object-cover, focused a little below the middle where the products are.
const HERO_WIDE = {
  width: 1744,
  height: 581,
  src: "/hero-wide.jpg",
  srcSet: "/hero-wide-720.webp 720w, /hero-wide-900.webp 900w, /hero-wide-1240.webp 1240w, /hero-wide-1744.webp 1744w, /hero-wide-2400.webp 2400w",
  // (the width of .container-page minus its padding)
  sizes: "(min-width: 1536px) 1392px, (min-width: 1280px) 1232px, calc(100vw - 48px)",
};
const HERO_TALL = {
  width: 1080,
  height: 1189,
  srcSet: "/hero-tall-480.webp 480w, /hero-tall-720.webp 720w, /hero-tall-1080.webp 1080w",
  sizes: "calc(100vw - 32px)",
};
const HERO_LOGO = { src: "/hero-logo.webp", width: 621, height: 512 };

// The feature strip (hero.features.<key>), in the order of the store's design: WhatsApp,
// all orders in one parcel, reliable shipping, inspected in China before shipping.
// "whatsapp" opens a chat with the store's number (Admin > Appearance > Store info).
// Built-in banner texts in src/locales/<lang>/common.json (Admin > Appearance > Texts,
// and the banner editor's bulk translate). Keep in step with BannerCopy above.
export const HERO_TEXT_KEYS = [
  "hero.srTitle",
  "hero.badge",
  "hero.subtitle",
  "hero.shopNow",
  "hero.browseOffers",
  ...["whatsapp", "oneParcel", "reliableShipping", "inspected"].flatMap((key) => [`hero.features.${key}.title`, `hero.features.${key}.subtitle`]),
];

const BANNER_BUTTONS = [
  { key: "whatsapp", icon: "/whatsapp-96.webp", to: "/contact" }, // public/whatsapp.png made small (96 px)
  { key: "oneParcel", icon: Package, to: "/shop" },
  { key: "reliableShipping", icon: Truck, to: "/faq#shipping" },
  { key: "inspected", icon: ShieldCheck, to: "/about" },
];

// Sizes of the banner's words: on phones in pixels; on wider screens in cqw (hundredths of
// the banner's width), with a floor so they stay readable on small tablets.
const COPY_SIZES = {
  phone: {
    logo: "h-11 w-auto",
    badge: "mt-1 px-3.5 py-1 text-xs",
    subtitle: "mt-1 max-w-[20rem] text-balance text-[15px] leading-5",
    line: "mt-1 h-[3px] w-14",
    buttons: "mt-1.5 gap-2",
    button: "h-9 gap-1.5 px-4 py-0 text-[13px]",
    icon: "h-4 w-4",
  },
  wide: {
    logo: "h-auto w-[10cqw] lg:w-[11cqw]",
    badge: "mt-[0.7cqw] px-[1.4cqw] py-[0.35cqw] text-[length:clamp(10px,1.35cqw,18px)]",
    subtitle: "mt-[0.6cqw] max-w-[30cqw] text-balance text-[length:clamp(11px,1.4cqw,19px)] leading-tight",
    line: "mt-[0.5cqw] h-[clamp(2px,0.3cqw,4px)] w-[7cqw]",
    buttons: "mt-[1.1cqw] gap-[0.7cqw]",
    button: "gap-[0.5cqw] px-[clamp(11px,1.4cqw,20px)] py-[clamp(5px,0.55cqw,9px)] text-[length:clamp(10px,0.95cqw,14px)]",
    icon: "h-[1.25em] w-[1.25em]",
  },
};

// Logo, badge, subtitle (with the design's green line) and the Shop buttons, in the
// visitor's language. wide: over the wide picture (else the phone band above the picture).
function BannerCopy({ onShopNow, onBrowseOffers, wide = false }) {
  const { t } = useLanguage();
  const size = COPY_SIZES[wide ? "wide" : "phone"];
  // Soft, deep shadows in the store's purple that grow a little on hover (the buttons lift)
  const lift = "transition-[background-color,box-shadow,translate] duration-200 hover:-translate-y-px motion-reduce:hover:translate-y-0";
  const shopClass = `btn-primary pointer-events-auto rounded-full shadow-[0_14px_30px_-6px_rgb(78_13_108/0.55),0_5px_12px_-2px_rgb(78_13_108/0.4)] hover:shadow-[0_18px_36px_-6px_rgb(78_13_108/0.6),0_6px_14px_-2px_rgb(78_13_108/0.45)] ${lift} ${size.button}`;
  // Browse offers: on computers only (on phones and tablets there is room for one button)
  const offersClass = `btn-light pointer-events-auto hidden rounded-full bg-white/90 text-primary-500 shadow-[0_14px_30px_-8px_rgb(78_13_108/0.4),0_4px_10px_-2px_rgb(78_13_108/0.22)] ring-1 ring-primary-500/15 hover:bg-white hover:shadow-[0_18px_36px_-8px_rgb(78_13_108/0.45),0_5px_12px_-2px_rgb(78_13_108/0.26)] lg:inline-flex ${lift} ${size.button}`;
  // (the icons get a soft drop shadow too, so they sit softly on the button)
  const shop = <><ShoppingBag className={`${size.icon} shrink-0 drop-shadow-[0_1.5px_2px_rgb(0_0_0/0.45)]`} aria-hidden="true" /> {t("hero.shopNow")}</>;
  const offers = <><BadgePercent className={`${size.icon} shrink-0 text-primary-600 drop-shadow-[0_1.5px_2px_rgb(78_13_108/0.4)]`} aria-hidden="true" /> {t("hero.browseOffers")}</>;
  return (
    <div className="flex flex-col items-center text-center">
      <img src={HERO_LOGO.src} width={HERO_LOGO.width} height={HERO_LOGO.height} alt="" decoding="async" className={`block [filter:drop-shadow(0_2px_3px_rgb(78_13_108/0.22))_drop-shadow(0_12px_20px_rgb(78_13_108/0.2))] ${size.logo}`} />
      <span className={`inline-flex w-fit items-center rounded-full bg-primary-500 font-bold leading-tight text-white shadow-[0_10px_24px_-8px_rgb(78_13_108/0.55),0_3px_8px_-3px_rgb(78_13_108/0.35)] [text-shadow:0_1px_2px_rgb(0_0_0/0.25)] ${size.badge}`}>
        {t("hero.badge")}
      </span>
      <p className={`font-extrabold text-secondary [text-shadow:0_1px_0_rgb(255_255_255/0.7),0_2px_12px_rgb(255_255_255/0.6)] ${size.subtitle}`}>{t("hero.subtitle")}</p>
      <span className={`block rounded-full bg-accent shadow-[0_2px_8px_rgb(138_201_38/0.55)] ${size.line}`} aria-hidden="true" />
      <span className={`flex flex-wrap justify-center ${size.buttons}`}>
        {onShopNow ? (
          <button type="button" onClick={onShopNow} className={shopClass}>{shop}</button>
        ) : (
          <Link to="/shop" className={shopClass}>{shop}</Link>
        )}
        {wide && (onBrowseOffers ? (
          <button type="button" onClick={onBrowseOffers} className={offersClass}>{offers}</button>
        ) : (
          <Link to="/offers" className={offersClass}>{offers}</Link>
        ))}
      </span>
    </div>
  );
}

function DefaultBanner({ onShopNow, onBrowseOffers, style }) {
  const { t, lang, dir } = useLanguage();
  const picture = (
    <picture className="block h-full w-full">
      <source media="(max-width: 639px)" type="image/webp" srcSet={HERO_TALL.srcSet} sizes={HERO_TALL.sizes} width={HERO_TALL.width} height={HERO_TALL.height} />
      <source type="image/webp" srcSet={HERO_WIDE.srcSet} sizes={HERO_WIDE.sizes} width={HERO_WIDE.width} height={HERO_WIDE.height} />
      <img
        src={HERO_WIDE.src}
        width={HERO_WIDE.width}
        height={HERO_WIDE.height}
        alt={t("hero.srTitle")}
        loading="eager"
        fetchpriority="high"
        decoding="async"
        className="block h-full w-full object-cover object-[50%_56%] max-sm:object-[50%_62%]"
      />
    </picture>
  );
  const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500";
  // The WhatsApp button: a chat with the store, with the chat button's greeting
  const chatLink = whatsappLink(useStoreInfo().whatsapp, t("chat.message"));
  // Phones: the picture slides up under the band's lower part and fades in from the top.
  // Its height is what remains of heightMobile after the 176px band and the 16% overlap
  // (16cqw: the wrapper below is a width container). Tablets, laptops and computers get
  // their own picture heights (Admin > Appearance > Banner).
  const pictureClass = `-mt-[16%] block h-[max(90px,calc(var(--hero-h-m,340px)_-_176px_+_16cqw))] w-full sm:mt-0 sm:h-[var(--hero-h-t,215px)] lg:h-[var(--hero-h-l,275px)] xl:h-[var(--hero-h-d,300px)] max-sm:[mask-image:linear-gradient(to_bottom,transparent,#000_15%)] ${focus}`;
  return (
    <section
      style={style}
      className="mx-auto w-[var(--hero-w-m,100%)] overflow-hidden rounded-2xl bg-white shadow-[0_24px_48px_-24px_rgb(78_13_108/0.4),0_8px_20px_-12px_rgb(17_26_46/0.18)] ring-1 ring-purple-900/10 sm:rounded-3xl sm:w-[var(--hero-w-t,100%)] lg:w-[var(--hero-w-l,100%)] xl:w-[var(--hero-w-d,100%)]"
      aria-labelledby="hero-title"
    >
      <h1 id="hero-title" className="sr-only" dir={dir} lang={lang}>{t("hero.srTitle")}</h1>
      <div className="relative max-sm:bg-[#f6eee8]" style={{ containerType: "inline-size" }}>
        {/* Phones: the words on a warm band above the picture */}
        <div className="relative z-10 flex h-[176px] flex-col items-center px-4 pt-2.5 sm:hidden">
          <BannerCopy onShopNow={onShopNow} />
        </div>

        {onShopNow ? (
          <button type="button" onClick={onShopNow} className={`cursor-pointer ${pictureClass}`} aria-label={t("hero.shopNow")}>
            {picture}
          </button>
        ) : (
          <Link to="/shop" className={pictureClass} aria-label={t("hero.shopNow")}>{picture}</Link>
        )}

        {/* Tablets and computers: the words on the picture's empty wall, at the left in
            every language like in the design (clicks pass through to the picture except
            on the buttons) */}
        <div className="pointer-events-none absolute inset-y-0 left-0 hidden w-[37%] items-center justify-center px-[1.5cqw] sm:flex">
          <BannerCopy onShopNow={onShopNow} onBrowseOffers={onBrowseOffers} wide />
        </div>
      </div>

      <nav className="flex flex-col gap-2 border-t border-purple-900/10 p-2 sm:p-3 lg:flex-row lg:items-stretch" aria-label={t("hero.badge")}>
       
       
        <div className="grid flex-1 grid-cols-2 gap-1.5 sm:grid-cols-4">
          {BANNER_BUTTONS.map(({ key, icon: Icon, to }) => (
            <SlideLink
              key={key}
              to={key === "whatsapp" ? chatLink || to : to}
              className={`flex items-center justify-center gap-2 rounded-xl px-2 py-2 text-center text-xs leading-tight text-secondary transition-colors hover:bg-primary-50 hover:text-primary-700 sm:text-sm ${focus}`}
            >
              {typeof Icon === "string" ? (
                <img src={Icon} alt="" width={32} height={32} loading="lazy" decoding="async" className="h-8 w-8 shrink-0" aria-hidden="true" />
              ) : (
                <Icon className="h-5 w-5 shrink-0 text-primary-600" aria-hidden="true" />
              )}
              <span className="min-w-0">
                <span className="block font-bold">{t(`hero.features.${key}.title`)}</span>
                {/* (an empty subtitle counts as missing for i18next, which would show its key) */}
                {t(`hero.features.${key}.subtitle`, { defaultValue: '' }) && <span className="block text-[11px] font-semibold text-slate-500 sm:text-xs">{t(`hero.features.${key}.subtitle`)}</span>}
              </span>
            </SlideLink>
          ))}
        </div>
      </nav>
    </section>
  );
}

const ALIGN = {
  start: "items-start text-start",
  center: "items-center text-center",
  end: "items-end text-end",
};

function SlideLink({ to, className, children }) {
  if (/^https?:\/\//i.test(to)) return <a href={to} className={className} target="_blank" rel="noopener noreferrer">{children}</a>;
  return <Link to={to} className={className}>{children}</Link>;
}

// The admin's own slides: swipe, arrows, dots, autoplay (paused on hover / focus and
// for visitors who prefer less motion).
function SlideBanner({ slides, autoplay, interval, style }) {
  const { t, lang, dir } = useLanguage();
  const trackRef = useRef(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = slides.length;
  const sign = dir === "rtl" ? -1 : 1;

  const goTo = useCallback((i) => {
    const next = (i + count) % count;
    setIndex(next);
    const track = trackRef.current;
    if (track) track.scrollTo({ left: sign * next * track.clientWidth, behavior: "smooth" });
  }, [count, sign]);

  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!autoplay || paused || reduce || count < 2) return undefined;
    const timer = setInterval(() => goTo(index + 1), Math.max(2, Number(interval) || 6) * 1000);
    return () => clearInterval(timer);
  }, [autoplay, paused, count, interval, index, goTo]);

  function onScroll() {
    const track = trackRef.current;
    if (!track?.clientWidth) return;
    const current = Math.round(Math.abs(track.scrollLeft) / track.clientWidth);
    if (current !== index) setIndex(Math.min(count - 1, Math.max(0, current)));
  }

  return (
    <section
      style={style}
      className="group relative mx-auto w-[var(--hero-w-m,100%)] overflow-hidden rounded-3xl bg-slate-200 shadow-xl sm:w-[var(--hero-w-t,100%)] lg:w-[var(--hero-w-l,100%)] xl:w-[var(--hero-w-d,100%)]"
      aria-roledescription="carousel"
      aria-label={t("hero.srTitle")}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div ref={trackRef} onScroll={onScroll} className="no-scrollbar flex h-[var(--hero-h-m,340px)] snap-x snap-mandatory overflow-x-auto sm:h-[var(--hero-h-t,215px)] lg:h-[var(--hero-h-l,275px)] xl:h-[var(--hero-h-d,300px)]">
        {slides.map((slide, i) => {
          const title = getText(slide.title, lang);
          const subtitle = getText(slide.subtitle, lang);
          const button = getText(slide.buttonText, lang);
          const alt = getText(slide.alt, lang) || title;
          const light = slide.textColor !== "dark";
          return (
            <div
              key={`${slide.image}-${i}`}
              className="relative h-full w-full shrink-0 snap-center"
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} / ${count}`}
              aria-hidden={i === index ? undefined : true}
            >
              <picture>
                {slide.mobileImage && <source media="(max-width: 639px)" srcSet={getImageUrl(slide.mobileImage)} />}
                <img
                  src={getImageUrl(slide.image)}
                  alt={alt || ""}
                  loading={i === 0 ? "eager" : "lazy"}
                  fetchpriority={i === 0 ? "high" : undefined}
                  className="absolute inset-0 h-full w-full object-cover"
                />
              </picture>
              {Number(slide.overlay) > 0 && (
                <div
                  className="absolute inset-0"
                  style={{ background: light ? `rgb(0 0 0 / ${Number(slide.overlay)}%)` : `rgb(255 255 255 / ${Number(slide.overlay)}%)` }}
                  aria-hidden="true"
                />
              )}
              {(title || subtitle || button) && (
                <div className={`relative z-10 flex h-full flex-col justify-center gap-3 px-6 py-8 sm:px-12 lg:px-16 ${ALIGN[slide.align] || ALIGN.start}`}>
                  {title && (
                    i === 0
                      ? <h1 className={`max-w-2xl text-3xl font-black leading-tight sm:text-5xl ${light ? "text-white drop-shadow" : "text-secondary"}`}>{title}</h1>
                      : <h2 className={`max-w-2xl text-3xl font-black leading-tight sm:text-5xl ${light ? "text-white drop-shadow" : "text-secondary"}`}>{title}</h2>
                  )}
                  {subtitle && <p className={`max-w-xl text-base font-semibold sm:text-xl ${light ? "text-white/90" : "text-slate-700"}`}>{subtitle}</p>}
                  {button && slide.buttonLink && (
                    <SlideLink to={slide.buttonLink} className="btn-primary mt-2 rounded-full px-7 py-3 text-base shadow-lg" >
                      {button} <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </SlideLink>
                  )}
                </div>
              )}
              {!button && slide.buttonLink && (
                <SlideLink to={slide.buttonLink} className="absolute inset-0 z-0">
                  <span className="sr-only">{title || t("hero.shopNow")}</span>
                </SlideLink>
              )}
            </div>
          );
        })}
      </div>

      {count > 1 && (
        <>
          <button
            type="button"
            onClick={() => goTo(index - 1)}
            aria-label={t("gallery.prev")}
            className="absolute start-3 top-1/2 z-20 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-secondary shadow-md hover:bg-white"
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => goTo(index + 1)}
            aria-label={t("gallery.next")}
            className="absolute end-3 top-1/2 z-20 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-secondary shadow-md hover:bg-white"
          >
            <ChevronRight size={20} aria-hidden="true" />
          </button>
          <div className="absolute inset-x-0 bottom-3 z-20 flex justify-center gap-2">
            {slides.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => goTo(i)}
                aria-label={`${i + 1} / ${count}`}
                aria-current={i === index ? "true" : undefined}
                className={`h-2.5 rounded-full transition-all ${i === index ? "w-7 bg-white" : "w-2.5 bg-white/60 hover:bg-white/90"}`}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}


export default function HeroBanner(props) {
  const { settings } = useSiteSettings();
  const banner = settings.banner;
  // Admin > Appearance > Banner sizes, clamped to the saved ranges so an old or
  // hand-edited value cannot break the layout (defaults in src/settings/schema.js).
  const px = (value, fallback, min, max) => `${Math.min(max, Math.max(min, Number(value) || fallback))}px`;
  const pct = (value) => `${Math.min(100, Math.max(50, Number(value) || 100))}%`;
  const bannerVars = {
    "--hero-h-m": px(banner.heightMobile, 340, 120, 900),
    "--hero-h-t": px(banner.heightTablet, 215, 160, 900),
    "--hero-h-l": px(banner.heightLaptop, 275, 160, 900),
    "--hero-h-d": px(banner.heightDesktop, 300, 160, 900),
    "--hero-w-m": pct(banner.widthMobile),
    "--hero-w-t": pct(banner.widthTablet),
    "--hero-w-l": pct(banner.widthLaptop),
    "--hero-w-d": pct(banner.widthDesktop),
  };
  if (banner.mode === "hidden") return null;
  const slides = (banner.slides || []).filter((slide) => slide.image);
  if (banner.mode === "custom" && slides.length) {
    return <SlideBanner slides={slides} autoplay={banner.autoplay} interval={banner.interval} style={bannerVars} />;
  }
  return <DefaultBanner {...props} style={bannerVars} />;
}
