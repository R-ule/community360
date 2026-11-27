'use strict';

(function () {
  const form = document.getElementById('form-login');
  const inputUsuario = document.getElementById('usuario');
  const inputPassword = document.getElementById('password');
  const mensaje = document.getElementById('mensaje-error');
  const boton = document.getElementById('btn-entrar');

  function mostrarError(texto) {
    mensaje.textContent = texto;
    mensaje.hidden = false;
  }

  form.addEventListener('submit', async function (ev) {
    ev.preventDefault();
    mensaje.hidden = true;

    const usuario = inputUsuario.value.trim();
    const password = inputPassword.value;
    if (!usuario || !password) {
      mostrarError('Escribe tu usuario y tu contraseña.');
      return;
    }

    boton.disabled = true;
    boton.textContent = 'Entrando…';
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: usuario, password: password }),
      });
      if (resp.ok) {
        window.location.replace('/dashboard');
        return;
      }
      let datos = {};
      try { datos = await resp.json(); } catch (e) { /* sin cuerpo JSON */ }
      mostrarError(datos.error || 'No se pudo iniciar sesión.');
      inputPassword.value = '';
      inputPassword.focus();
    } catch (e) {
      mostrarError('No se pudo conectar con el servidor.');
    } finally {
      boton.disabled = false;
      boton.textContent = 'Entrar';
    }
  });
})();
