(() => {
  'use strict';
  const drive = window.QuadroDrive;
  const board = window.QuadroAttachmentBoard;
  const $ = id => document.getElementById(id);
  const types = new Set(['image/jpeg','image/png','image/webp']);
  const maxImage = 5 * 1024 * 1024;
  const maxBackup = 64 * 1024 * 1024;
  const maxCount = 3;
  const draft = [];
  let editQueue = [];
  let editTarget;
  let editContext;
  let editing = false;
  let working = false;
  let uploadingContext = null;
  let connectingPanel = false;
  let viewer;
  let imageUrl;
  let pendingRemoval;
  const previewUrls = { capture: [], detail: [], view: [] };
  const previewGeneration = { capture: 0, detail: 0, view: 0 };
  function clearPreviews(which) {
    previewGeneration[which]++;
    for (const url of previewUrls[which]) URL.revokeObjectURL(url);
    previewUrls[which] = [];
  }
  const feedbackTimers = {};
  function setFeedback(which, state) {
    const control = $(which === 'capture' ? 'captureAddImages' : 'detailAddImages');
    clearTimeout(feedbackTimers[which]);
    control.classList.remove('is-uploading','is-success','is-error');
    if (!state) return;
    control.classList.add('is-' + state);
    if (state !== 'uploading') feedbackTimers[which] = setTimeout(() => {
      control.classList.remove('is-success','is-error');
    }, 2500);
  }

  function confirmRemoval(item, action) {
    if (working || $('attachmentRemoveConfirm').open) return;
    pendingRemoval = { action, context: editContext };
    $('attachmentRemoveName').textContent = item.name;
    $('attachmentRemoveConfirm').showModal();
  }

  $('cancelAttachmentRemove').onclick = () => $('attachmentRemoveConfirm').close();
  $('confirmAttachmentRemove').onclick = () => {
    const pending = pendingRemoval;
    $('attachmentRemoveConfirm').close();
    if (pending && editing && board.canEditDetail(pending.context) && !working) pending.action();
  };
  $('attachmentRemoveConfirm').addEventListener('close', () => { pendingRemoval = null; });

  function report(id, message = '') {
    $(id).textContent = message;
    $(id).hidden = !message;
  }

  function button(label, action) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.onclick = action;
    return control;
  }

  function listItem(container, ...children) {
    const li = document.createElement('li');
    li.append(...children);
    container.append(li);
  }

  function shortName(name) {
    return name.replace(/\.(?:png|jpe?g|webp)$/i, '') || name;
  }

  function resizeAttachments(wrapper, list) {
    const field = wrapper.querySelector('textarea');
    field.style.paddingBottom = '';
    wrapper.style.removeProperty('--attachment-extra');
  }

  function makeChip(item, removeAction, which) {
    const li = document.createElement('li');
    li.className = 'attachment-preview';
    const img = document.createElement('img');
    img.alt = item.name;
    const generation = previewGeneration[which];
    const attach = blob => {
      if (generation !== previewGeneration[which]) return;
      const url = URL.createObjectURL(blob);
      previewUrls[which].push(url);
      img.src = url;
    };
    if (!$((which === 'capture' ? 'capture' : 'detail') + 'AttachmentPanel').hidden) {
      if (item.blob) attach(item.blob);
      else imageBlob(item).then(attach).catch(() => { li.classList.add('preview-unavailable'); });
    }
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', 'Visualizar ' + item.name);
    const open = () => {
      const items = which === 'capture' ? [...draft] : [...(editTarget?.attachments ?? []), ...editQueue];
      const index = items.indexOf(item);
      if (index >= 0) showImage(item, items, index);
    };
    img.onclick = open;
    img.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } };
    const label = document.createElement('span');
    label.textContent = shortName(item.name);
    label.title = item.name;
    const remove = button('×', removeAction);
    remove.setAttribute('aria-label', 'Remover ' + item.name);
    li.append(img, label, remove);
    return li;
  }

  function renderDraft() {
    const list = $('captureImageList');
    clearPreviews('capture');
    list.replaceChildren();
    draft.forEach((item, index) => {
      list.append(makeChip(item, () => {
        if (working) return;
        draft.splice(index, 1);
        renderDraft();
        report('captureImageStatus');
      }, 'capture'));
    });
    list.hidden = !draft.length;
    $('captureAttachmentPanel').dataset.slots = Math.min(maxCount, draft.length + 1);
    resizeAttachments($('captureInputWrap'), list);
    $('captureAddImages').disabled = working;
    $('capturePasteImage').disabled = $('captureChooseImage').disabled = working || draft.length >= maxCount;
    $('capturePasteImage').hidden = $('captureChooseImage').hidden = draft.length >= maxCount;
    $('captureAttachmentCount').textContent = String(draft.length);
    $('captureAttachmentCount').hidden = !draft.length;
  }

  function fileItems(files, available) {
    if (files.length > available) throw Error('O cartão pode ter até três imagens.');
    return files.map(file => {
      if (!types.has(file.type) || !file.size || file.size > maxImage) {
        throw Error('Escolha imagens PNG, JPEG ou WebP de até 5 MB cada.');
      }
      return { name: file.name.slice(0, 180), blob: file };
    });
  }

  async function uploadItems(items) {
    const refs = [];
    // During an edit, later pastes append to this same array while upload awaits.
    for (const item of items) {
      if (!item.checked) {
        const bitmap = await createImageBitmap(item.blob).catch(() => null);
        if (!bitmap) throw Error('A imagem ' + item.name + ' não pôde ser lida.');
        bitmap.close();
        item.checked = true;
      }
      const owner = drive.owner();
      if (!owner) throw Error('Conecte o Google Drive para enviar a imagem.');
      const id = await drive.upload(item, 'Quadro Dev - ' + item.name);
      refs.push({ id, name: item.name, type: item.blob.type, size: item.blob.size, owner });
    }
    return refs;
  }

  async function operate(statusId, message, operation) {
    if (working) return;
    working = true;
    $('driveBackup').disabled = $('driveRestore').disabled = true;
    $('captureAddImages').disabled = $('detailAddImages').disabled = true;
    $('capturePasteImage').disabled = $('detailPasteImage').disabled = true;
    $('captureChooseImage').disabled = $('detailChooseImage').disabled = true;
    report(statusId, message);
    window.dispatchEvent(new Event('quadro-drive-change'));
    try {
      return await operation();
    } catch (error) {
      report(statusId, (error instanceof TypeError ? 'Verifique a conexão e tente novamente.' : error.message));
    } finally {
      working = false;
      renderDraft();
      window.dispatchEvent(new Event('quadro-drive-change'));
    }
  }

  function attachmentsConnected(owner) {
    return drive.connected() && (!owner || drive.owner() === owner);
  }

  async function connectIfNeeded(owner) {
    if (!attachmentsConnected(owner)) await drive.connect(owner);
    if (!attachmentsConnected(owner)) throw Error('A autoriza??o do Drive mudou. Tente novamente.');
  }

  function openFilePicker(input) {
    // The chooser must be opened from the click, before any network request.
    if (!working) $(input).click();
  }

  async function toggleAttachmentPanel(which) {
    if (working || connectingPanel) return;
    const panel = $(which + 'AttachmentPanel');
    const control = $(which === 'capture' ? 'captureAddImages' : 'detailAddImages');
    const context = which === 'detail' ? editContext : null;
    const key = window.QuadroPersistence.key;
    const statusId = which === 'capture' ? 'captureImageStatus' : 'detailImageStatus';
    if (!panel.hidden) {
      panel.hidden = true;
      control.setAttribute('aria-expanded','false');
      clearPreviews(which);
      return;
    }
    if (which === 'detail' && !board.canEditDetail(context)) {
      report(statusId, 'O cartão mudou. Feche e abra a nota novamente.');
      return;
    }
    const owner = which === 'detail' ? board.detailCard()?.attachments?.[0]?.owner : undefined;
    if (!attachmentsConnected(owner)) {
      connectingPanel = true;
      try {
        await connectIfNeeded(owner);
      } catch (error) {
        if (which === 'capture' || (editing && board.canEditDetail(context))) report(statusId, error.message);
        return;
      } finally {
        connectingPanel = false;
      }
    }
    if (key !== window.QuadroPersistence.key ||
        (which === 'detail' && (!editing || !board.canEditDetail(context)))) return;
    panel.hidden = false;
    report(statusId);
    control.setAttribute('aria-expanded','true');
    if (which === 'capture') renderDraft();
    else renderDetail(board.detailCard(), true);
  }
  $('captureAddImages').onclick = () => void toggleAttachmentPanel('capture');
  $('captureChooseImage').onclick = () => openFilePicker('captureImages');
  function addCaptureFiles(files) {
    if (!files.length || working) return;
    try { draft.push(...fileItems(files, maxCount - draft.length)); renderDraft(); report('captureImageStatus'); }
    catch (error) { report('captureImageStatus', error.message); }
  }
  $('captureImages').onchange = event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    addCaptureFiles(files);
  };

  function renderDetail(card, edit) {
    const context = card ? board.editContext() : null;
    if (context !== editContext) {
      editQueue = [];
      editContext = context;
      report('detailImageStatus');
    }
    editTarget = card;
    editing = edit;
    const refs = card?.attachments ?? [];
    const host = $('detailImageList');
    clearPreviews('view');
    host.replaceChildren();
    $('detailAttachments').hidden = !card || !refs.length || edit;
    $('detailAddImages').hidden = !edit;
    $('detailAddImages').disabled = working;
    $('detailPasteImage').disabled = $('detailChooseImage').disabled = working || refs.length + editQueue.length >= maxCount;
    $('detailPasteImage').hidden = $('detailChooseImage').hidden = refs.length + editQueue.length >= maxCount;
    $('detailRetryImages').hidden = !editQueue.length;
    $('detailRetryImages').disabled = working;
    $('detailAttachmentCount').textContent = String(refs.length + editQueue.length);
    $('detailAttachmentCount').hidden = !(refs.length + editQueue.length);
    $('detailAttachmentPanel').dataset.slots = Math.min(maxCount, refs.length + editQueue.length + 1);
    const editList = $('detailEditList');
    clearPreviews('detail');
    editList.replaceChildren();
    editList.hidden = !edit || !(refs.length || editQueue.length);
    if (edit) {
      refs.forEach((ref, index) => editList.append(makeChip(ref, () => {
        confirmRemoval(ref, () => {
        try {
          board.saveAttachments(context, refs.filter((_, i) => i !== index));
          renderDetail(board.detailCard(), true);
          report('detailImageStatus', 'Anexo removido do cartão. A imagem continua no Drive.');
        } catch (error) { report('detailImageStatus', error.message); }
        });
      }, 'detail')));
      editQueue.forEach((item, index) => editList.append(makeChip(item, () => {
        confirmRemoval(item, () => {
        editQueue.splice(index, 1);
        renderDetail(board.detailCard(), true);
        });
      }, 'detail')));
      requestAnimationFrame(() => resizeAttachments($('detailEditorWrap'), editList));
      return;
    }
    if (!refs.length) return;
    const count = document.createElement('span');
    count.className = 'attachment-count';
    count.textContent = 'Anexos';
    host.append(count);
    for (const [index, ref] of refs.entries()) {
      const open = button(shortName(ref.name), () => showImage(ref, refs, index));
      open.title = ref.name;
      open.setAttribute('aria-label', 'Abrir ' + ref.name);
      open.classList.add('attachment-note-thumbnail');
      const image = document.createElement('img');
      image.alt = '';
      image.hidden = true;
      const generation = previewGeneration.view;
      if (attachmentsConnected(ref.owner)) imageBlob(ref).then(blob => {
        if (generation !== previewGeneration.view) return;
        const url = URL.createObjectURL(blob);
        previewUrls.view.push(url);
        image.src = url;
        image.hidden = false;
      }).catch(() => {});
      open.prepend(image);
      host.append(open);
    }
  }

  async function uploadEdit() {
    const context = editContext;
    if (!editing || !board.canEditDetail(context) || working) return;
    const currentRefs = board.detailCard().attachments ?? [];
    setFeedback('detail', 'uploading');
    uploadingContext = context;
    const uploaded = await operate('detailImageStatus', 'Enviando imagens…', async () => {
      await connectIfNeeded(currentRefs[0]?.owner);
      if (!board.canEditDetail(context)) throw Error('O cartão mudou. Feche e abra a nota novamente.');
      const refs = await uploadItems(editQueue);
      board.saveAttachments(context, [...currentRefs, ...refs]);
      editQueue = [];
      report('detailImageStatus');
      return true;
    });
    uploadingContext = null;
    setFeedback('detail', uploaded ? 'success' : 'error');
    if (board.canEditDetail(context)) renderDetail(board.detailCard(), editing);
  }

  $('detailAddImages').onclick = () => void toggleAttachmentPanel('detail');
  $('detailChooseImage').onclick = () => openFilePicker('detailImages');
  $('detailRetryImages').onclick = () => void uploadEdit();
  document.addEventListener('pointerdown', event => {
    if ($('attachmentRemoveConfirm').contains(event.target)) return;
    for (const which of ['capture','detail']) {
      const panel = $(which + 'AttachmentPanel');
      const control = $(which === 'capture' ? 'captureAddImages' : 'detailAddImages');
      if (!panel.hidden && !panel.contains(event.target) && !control.contains(event.target)) {
        panel.hidden = true;
        control.setAttribute('aria-expanded','false');
        clearPreviews(which);
      }
    }
  });
  function addDetailFiles(files) {
    if (!files.length || (working && uploadingContext !== editContext) || !board.canEditDetail(editContext)) return;
    try {
      editQueue.push(...fileItems(files, maxCount - (board.detailCard().attachments?.length ?? 0) - editQueue.length));
      renderDetail(editTarget, true);
      if (!working) void uploadEdit();
    } catch (error) { report('detailImageStatus', error.message); }
  }
  for (const which of ['capture', 'detail']) {
    const panel = $(which + 'AttachmentPanel');
    panel.addEventListener('dragover', event => {
      if (Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
    });
    panel.addEventListener('drop', event => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      if (which === 'capture') addCaptureFiles(Array.from(event.dataTransfer.files));
      else addDetailFiles(Array.from(event.dataTransfer.files));
    });
  }
  async function pasteImage(which) {
    const button = $(which + 'PasteImage');
    const panel = $(which + 'AttachmentPanel');
    const status = which + 'ImageStatus';
    const context = editContext;
    const key = window.QuadroPersistence.key;
    const current = () => !panel.hidden && key === window.QuadroPersistence.key &&
      (which === 'capture' ? board.writable() : editing && board.canEditDetail(context));
    if (working || button.disabled || !current()) return;
    if (!navigator.clipboard?.read) {
      report(status, 'Este navegador não permite ler imagens aqui. Use Adicionar imagem.');
      return;
    }
    button.disabled = true;
    try {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        const type = item.types.find(t => types.has(t));
        if (!type) continue;
        const blob = await item.getType(type);
        files.push(new File([blob], 'Imagem-' + Date.now() + '-' + (files.length + 1) + '.' + type.split('/')[1], { type }));
      }
      if (!current() || working) return;
      if (!files.length) {
        report(status, 'Copie uma imagem PNG, JPEG ou WebP e toque em Colar imagem novamente.');
        return;
      }
      if (which === 'capture') addCaptureFiles(files);
      else addDetailFiles(files);
    } catch (error) {
      if (current()) report(status, error.name === 'NotAllowedError'
        ? 'O acesso à área de transferência foi negado. Permita a colagem ou use Adicionar imagem.'
        : 'Não foi possível colar. Copie a imagem novamente ou use Adicionar imagem.');
    } finally {
      button.disabled = working || button.hidden;
    }
  }
  $('capturePasteImage').onclick = () => void pasteImage('capture');
  $('detailPasteImage').onclick = () => void pasteImage('detail');

  document.addEventListener('paste', event => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;

    const detail = $('cardDetail');
    const capture = $('captureDialog');
    const modal = document.querySelector('dialog:modal');
    if (document.querySelector('dialog:modal:not(#cardDetail):not(#captureDialog)')) return;
    const inDetail = detail.open && (detail.contains(event.target) ||
      (!modal && event.target === document.body) || modal === detail);
    if (inDetail) {
      if (!board.canEditDetail(editContext) || !$('detailArchiveConfirm').hidden ||
          (working && uploadingContext !== editContext)) return;
      event.preventDefault();
      if (!editing) $('editDescription').click();
      if (!editing) return;
      $('detailAttachmentPanel').hidden = false;
      $('detailAddImages').setAttribute('aria-expanded', 'true');
      addDetailFiles(files);
    } else if ((capture.open || $('captureBody').contains(event.target)) &&
               !$('captureBody').hidden && board.writable() && !working) {
      event.preventDefault();
      $('captureAttachmentPanel').hidden = false;
      $('captureAddImages').setAttribute('aria-expanded', 'true');
      addCaptureFiles(files);
    }
  });

  $('detailImages').onchange = event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    addDetailFiles(files);
  };

  function closeViewerImage() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
    $('attachmentImage').removeAttribute('src');
    $('attachmentViewport').hidden = true;
    $('attachmentZoom').hidden = true;
    $('attachmentViewport').classList.remove('is-zoomed');
    $('attachmentZoom').textContent = 'Ampliar imagem';
    $('attachmentZoom').setAttribute('aria-pressed','false');
  }

  async function imageBlob(ref) {
    if (!attachmentsConnected(ref.owner)) throw Error('Conecte o Google Drive para visualizar a imagem.');
    const blob = await drive.download(ref.id);
    if (blob.size !== ref.size || (blob.type !== ref.type && blob.type !== 'application/octet-stream')) {
      throw Error('A imagem no Drive foi alterada desde que foi anexada.');
    }
    return blob.type === ref.type ? blob : new Blob([blob], { type: ref.type });
  }

  async function loadViewerImage(current) {
    const dialog = $('attachmentViewer');
    report('attachmentStatus', 'Buscando imagem no Drive…');
    $('attachmentConnect').hidden = true;
    try {
      const blob = current.ref.blob || await imageBlob(current.ref);
      if (viewer !== current || !dialog.open) return;
      const img = $('attachmentImage');
      closeViewerImage();
      imageUrl = URL.createObjectURL(blob);
      img.alt = current.ref.name;
      img.src = imageUrl;
      await img.decode();
      if (viewer !== current || !dialog.open) return;
      $('attachmentViewport').style.setProperty('--image-width', img.naturalWidth + 'px');
      $('attachmentViewport').hidden = false;
      $('attachmentZoom').hidden = false;
      report('attachmentStatus');
    } catch (error) {
      if (viewer !== current || !dialog.open) return;
      report('attachmentStatus', error instanceof TypeError ? 'Verifique a conexão e abra o anexo novamente.' : error.message);
      $('attachmentConnect').hidden = attachmentsConnected(current.ref.owner);
    }
  }

  function selectViewerImage(items, index) {
    renameState = null;
    const ref = items[index];
    viewer = { ref, items, index };
    $('attachmentTitle').textContent = ref.name;
    $('attachmentNameReadonly').textContent = ref.name;
    const canRename = Boolean(ref.blob || (board.detailCard()?.attachments?.some(item => item.id === ref.id) && board.canEditDetail(board.editContext())));
    $('attachmentViewer').setAttribute('aria-labelledby', canRename ? 'attachmentTitle' : 'attachmentNameReadonly');
    $('attachmentNameControl').hidden = !canRename;
    $('attachmentNameReadonly').hidden = canRename;
    $('attachmentNameInput').hidden = true;
    $('attachmentNavigation').hidden = items.length < 2;
    $('attachmentPrevious').disabled = index === 0;
    $('attachmentNext').disabled = index === items.length - 1;
    $('attachmentPosition').textContent = (index + 1) + ' / ' + items.length;
    closeViewerImage();
    void loadViewerImage(viewer);
  }

  function showImage(ref, items = [ref], index = 0) {
    if (!$('attachmentViewer').open) $('attachmentViewer').showModal();
    selectViewerImage(items, index);
  }
  $('attachmentPrevious').onclick = () => { if (viewer && viewer.index > 0) selectViewerImage(viewer.items, viewer.index - 1); };
  $('attachmentNext').onclick = () => { if (viewer && viewer.index < viewer.items.length - 1) selectViewerImage(viewer.items, viewer.index + 1); };

  $('attachmentViewer').addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    if (event.key === 'ArrowLeft' && !$('attachmentPrevious').disabled) { event.preventDefault(); $('attachmentPrevious').click(); }
    if (event.key === 'ArrowRight' && !$('attachmentNext').disabled) { event.preventDefault(); $('attachmentNext').click(); }
  });
  function splitAttachmentName(name) { const match = String(name).match(/^(.*)(\.[^.\/\\]+)$/); return match && match[1] ? {base: match[1], extension: match[2]} : {base: String(name), extension: ''}; }
  let renameState = null;
  function cancelAttachmentRename() { renameState = null; $('attachmentNameInput').hidden = true; if (viewer) $('attachmentNameControl').hidden = false; }
  $('attachmentNameControl').onclick = () => { if (!viewer || working) return; const parts = splitAttachmentName(viewer.ref.name); renameState = {viewer, extension: parts.extension}; const input = $('attachmentNameInput'); input.value = parts.base; $('attachmentNameControl').hidden = true; input.hidden = false; input.focus(); input.select(); };
  function saveAttachmentRename() {
    const state = renameState, current = viewer;
    if (!state || state.viewer !== current || !current || working) return;
    const base = $('attachmentNameInput').value.trim();
    const name = base + state.extension;
    if (!base || name.length > 180) { report('attachmentStatus', 'Informe um nome de até 180 caracteres.'); $('attachmentNameInput').focus(); return; }
    if (current.ref.blob) {
      current.ref.name = name;
      if (draft.includes(current.ref)) renderDraft();
      else if (editQueue.includes(current.ref)) renderDetail(board.detailCard(), true);
    } else {
      const context = board.editContext();
      if (!board.canEditDetail(context)) { report('attachmentStatus', 'A nota mudou. Abra o anexo novamente.'); return; }
      const refs = board.detailCard().attachments ?? [];
      if (!refs.some(ref => ref.id === current.ref.id)) { report('attachmentStatus', 'O anexo mudou. Abra-o novamente.'); return; }
      try {
        board.saveAttachments(context, refs.map(ref => ref.id === current.ref.id ? {...ref, name} : ref));
        renderDetail(board.detailCard(), editing);
      } catch (error) { report('attachmentStatus', error.message); return; }
    }
    current.ref.name = name;
    $('attachmentTitle').textContent = name;
    $('attachmentNameReadonly').textContent = name;
    $('attachmentImage').alt = name;
    cancelAttachmentRename();
    report('attachmentStatus', 'Nome atualizado no Quadro Dev.');
  }
  $('attachmentNameInput').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); saveAttachmentRename(); } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelAttachmentRename(); $('attachmentNameControl').focus(); } });
  $('attachmentNameInput').addEventListener('blur', () => { if (renameState) saveAttachmentRename(); });

  $('attachmentConnect').onclick = async () => {
    const current = viewer;
    if (!current) return;
    try {
      await connectIfNeeded(current.ref.owner);
      if (viewer !== current || !$('attachmentViewer').open) return;
      if (!editing && $('cardDetail').open) renderDetail(board.detailCard(), false);
      await loadViewerImage(current);
    } catch (error) { if (viewer === current) report('attachmentStatus', error.message); }
  };

  $('attachmentClose').onclick = () => $('attachmentViewer').close();
  $('attachmentViewer').addEventListener('close', () => { renameState = null; viewer = null; closeViewerImage(); });
  $('attachmentZoom').onclick = () => {
    const zoomed = $('attachmentViewport').classList.toggle('is-zoomed');
    $('attachmentZoom').textContent = zoomed ? 'Ajustar à tela' : 'Ampliar imagem';
    $('attachmentZoom').setAttribute('aria-pressed', String(zoomed));
  };

  const cards = value => value.projects.flatMap(project => project.cards);
  function validateCard(card) {
    const refs = card.attachments;
    if (refs === undefined) return;
    if (!Array.isArray(refs) || refs.length > maxCount || refs.some(ref =>
      !ref || !drive.isId(ref.id) || typeof ref.name !== 'string' || !ref.name || ref.name.length > 180 ||
      !types.has(ref.type) || !Number.isSafeInteger(ref.size) || ref.size < 1 || ref.size > maxImage ||
      (ref.owner !== undefined && !drive.isId(ref.owner))
    ) || new Set(refs.map(ref => ref.id)).size !== refs.length) throw Error('Há referências de anexos inválidas no quadro.');
  }

  const refsIn = value => new Map(cards(value).flatMap(card => card.attachments ?? []).map(ref => [ref.id,ref]));
  function encode(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(Error('Não foi possível preparar a imagem para o backup.'));
      reader.readAsDataURL(blob);
    });
  }

  async function backup() {
    await operate('driveStatus', 'Preparando o backup com imagens…', async () => {
      const snapshot = board.validate(board.read());
      const refs = [...refsIn(snapshot).values()];
      if (refs.length) await connectIfNeeded(refs.find(ref => ref.owner)?.owner);
      if (refs.reduce((sum, ref) => sum + ref.size, 0) > 0.7 * maxBackup) {
        throw Error('As imagens ultrapassam o limite de 64 MB deste backup.');
      }
      const images = [];
      for (const ref of refs) images.push({ id: ref.id, data: await encode(await imageBlob(ref)) });
      const value = { format: 'quadro-dev-anexos', version: 1, board: snapshot, images };
      if (new Blob([JSON.stringify(value, null, 2)]).size > maxBackup) throw Error('O backup ultrapassa 64 MB.');
      board.download(value, 'Quadro_Dev_Backup_com_imagens.json');
      report('driveStatus', 'Backup exportado com ' + images.length + ' imagem(ns).');
    });
  }

  async function parseBackup(file) {
    if (file.size > maxBackup) throw Error('O arquivo de backup ultrapassa 64 MB.');
    const data = JSON.parse(await file.text());
    if (data?.format !== 'quadro-dev-anexos' || data.version !== 1 || !Array.isArray(data.images)) {
      throw Error('Escolha um backup do Quadro Dev oficial com imagens.');
    }
    board.validate(data.board);
    const refs = refsIn(data.board);
    const files = new Map();
    for (const image of data.images) {
      const ref = refs.get(image?.id);
      if (!ref || files.has(ref.id) || typeof image.data !== 'string' ||
          image.data.length !== 4 * Math.ceil(ref.size / 3)) throw Error('O backup tem imagens inválidas.');
      const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
      if (bytes.byteLength !== ref.size) throw Error('O tamanho da imagem no backup não confere.');
      files.set(ref.id, { name: ref.name, blob: new Blob([bytes], { type: ref.type }) });
    }
    if (files.size !== refs.size) throw Error('Faltam imagens nesse backup.');
    return { data, files };
  }

  $('driveBackup').onclick = backup;
  $('driveRestore').onclick = () => openFilePicker('driveBackupFile');
  $('driveBackupFile').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || working) return;
    await operate('driveStatus', 'Verificando o backup…', async () => {
      if (!drive.connected()) throw Error('Conecte o Google Drive antes de restaurar o backup.');
      const key = window.QuadroPersistence.key;
      if (!board.canApply()) throw Error('Feche a edição antes de restaurar o backup.');
      const original = JSON.stringify(board.read());
      const { data, files } = await parseBackup(file);
      if (window.QuadroPersistence.key !== key || JSON.stringify(board.read()) !== original || !board.canApply()) {
        throw Error('O quadro mudou. Selecione o backup novamente.');
      }
      if (!confirm('Substituir os projetos e cartões deste quadro pelo backup e enviar cópias das imagens ao Drive?')) return;
      const target = data.board;
      const updated = new Map();
      report('driveStatus', 'Restaurando as imagens…');
      for (const [id, item] of files) {
        const [ref] = await uploadItems([item]);
        updated.set(id, ref);
      }
      if (window.QuadroPersistence.key !== key || JSON.stringify(board.read()) !== original || !board.canApply()) {
        throw Error('O quadro mudou durante a restauração. Selecione o backup novamente para tentar.');
      }
      for (const card of cards(target)) {
        if (card.attachments) card.attachments = card.attachments.map(ref => updated.get(ref.id));
      }
      localStorage.setItem(window.QuadroPersistence.key + ':antes-restaurar', original);
      board.replace(target);
      report('driveStatus', 'Backup restaurado. A sincronização foi agendada.');
    });
  };

  function renderReadOnly(host, card) {
    host.replaceChildren();
    const refs = card.attachments ?? [];
    if (!refs.length) return;
    const list = document.createElement('ul');
    for (const ref of refs) listItem(list, button(ref.name, () => showImage(ref)));
    host.append(list);
  }

  window.QuadroAttachments = {
    renderReadOnly, validateCard, renderDetail, backup, setFeedback, busy: () => working,
    hasDraftImages: () => draft.length > 0,
    captureStatus: message => report('captureImageStatus', message),
    uploadDraft: () => operate('captureImageStatus', 'Preparando o envio…', async () => {
      if (!drive.connected()) await connectIfNeeded();
      report('captureImageStatus', 'Enviando imagens…');
      try {
        return await uploadItems(draft);
      } catch (error) {
        if (!drive.connected()) {
          throw Error('A autorização expirou durante o envio. Toque no mesmo projeto para renovar e tentar de novo.');
        }
        throw error;
      }
    }),
    clearDraft: () => {
      draft.length = 0;
      $('captureAttachmentPanel').hidden = true;
      $('captureAddImages').setAttribute('aria-expanded','false');
      renderDraft();
      report('captureImageStatus');
    }
  };
  let draftKey = window.QuadroPersistence.key;
  window.addEventListener('quadro-session-change', () => {
    const key = window.QuadroPersistence.key;
    if (key === draftKey) return;
    draftKey = key;
    window.QuadroAttachments.clearDraft();
    if ($('attachmentViewer').open) $('attachmentViewer').close();
    clearPreviews('detail');
    clearPreviews('view');
  });
  window.addEventListener('resize', () => {
    resizeAttachments($('captureInputWrap'), $('captureImageList'));
    if (editing) resizeAttachments($('detailEditorWrap'), $('detailEditList'));
  });
  $('cardDetail').addEventListener('close', () => {
    if ($('cardDetail').open) return;
    if ($('attachmentRemoveConfirm').open) $('attachmentRemoveConfirm').close();
    $('detailAttachmentPanel').hidden = true;
    $('detailAddImages').setAttribute('aria-expanded','false');
    clearPreviews('detail');
    renderDetail(null, false);
  });
})();
