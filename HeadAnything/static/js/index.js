// Head Anything project page: minimal page script (the Face Anything index.js also preloads interpolation images and uses
// interact.js, neither of which this page needs).
window.HELP_IMPROVE_VIDEOJS = false;

$(document).ready(function () {
  $(".navbar-burger").click(function () {
    $(".navbar-burger").toggleClass("is-active");
    $(".navbar-menu").toggleClass("is-active");
  });
  if (window.bulmaCarousel && document.querySelector('.carousel')) {
    bulmaCarousel.attach('.carousel', {
      slidesToScroll: 1, slidesToShow: 1, loop: false, infinite: false, pagination: false, autoplay: false,
    });
  }
});
