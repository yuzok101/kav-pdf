// If the editor module itself fails to load (bad MIME, network, old WebView),
// the page would otherwise sit forever on "loading" with a disabled button.
// After a generous wait, say so plainly and offer a retry.
setTimeout(function () {
  var choose = document.getElementById('choose');
  if (!choose || !choose.disabled) return;
  var notice = document.getElementById('notice');
  if (notice) notice.textContent = 'הרכיבים לא נטענו. בדקו חיבור ונסו שוב.';
  var restart = document.getElementById('restart');
  if (restart) {
    restart.hidden = false;
    restart.textContent = 'נסה שוב';
    restart.onclick = function () { location.reload(); };
  }
}, 25000);
