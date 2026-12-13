const form = document.getElementById('f');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('m');
  msg.textContent = 'Verbinde …';
  msg.textContent = await window.auralisDesktop.setServer(document.getElementById('u').value.trim());
});
