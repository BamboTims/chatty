const refs = {
  statusPill: document.getElementById('status-pill'),
  logoutButton: document.getElementById('logout-button'),
  currentUser: document.getElementById('current-user'),
  registerName: document.getElementById('register-name'),
  registerEmail: document.getElementById('register-email'),
  registerPassword: document.getElementById('register-password'),
  registerButton: document.getElementById('register-button'),
  loginEmail: document.getElementById('login-email'),
  loginPassword: document.getElementById('login-password'),
  loginButton: document.getElementById('login-button'),
  dmUserId: document.getElementById('dm-user-id'),
  createDmButton: document.getElementById('create-dm-button'),
  groupName: document.getElementById('group-name'),
  groupMemberIds: document.getElementById('group-member-ids'),
  createGroupButton: document.getElementById('create-group-button'),
  conversationsList: document.getElementById('conversations-list'),
  threadTitle: document.getElementById('thread-title'),
  typingIndicator: document.getElementById('typing-indicator'),
  presenceSummary: document.getElementById('presence-summary'),
  messagesList: document.getElementById('messages-list'),
  messageInput: document.getElementById('message-input'),
  sendButton: document.getElementById('send-button'),
  notificationsList: document.getElementById('notifications-list'),
};

const storageKey = 'chatty.auth_token';
const state = {
  token: localStorage.getItem(storageKey),
  me: null,
  socket: null,
  selectedConversationId: null,
  conversations: [],
  messagesByConversationId: new Map(),
  typingByConversationId: new Map(),
  presenceByUserId: new Map(),
  notifications: [],
  typingDraftActive: false,
  typingDraftTimeout: null,
};

function setStatus(text, variant = 'default') {
  refs.statusPill.textContent = text;
  refs.statusPill.style.borderColor = variant === 'error' ? '#9f1c33' : '#19191922';
  refs.statusPill.style.color = variant === 'error' ? '#9f1c33' : '#16130f';
}

function setAuthToken(token) {
  state.token = token;
  if (!token) {
    localStorage.removeItem(storageKey);
    return;
  }
  localStorage.setItem(storageKey, token);
}

async function api(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${response.status} ${response.statusText}: ${text}`);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

function ensureSocket() {
  if (!state.token) {
    return;
  }

  if (state.socket) {
    state.socket.disconnect();
  }

  state.socket = io(window.location.origin, {
    transports: ['websocket'],
    auth: {
      token: state.token,
      deviceId: `browser-${Math.random().toString(16).slice(2)}`,
    },
  });

  state.socket.on('connect', () => {
    setStatus('Connected');
    if (state.selectedConversationId) {
      joinConversation(state.selectedConversationId);
    }
  });

  state.socket.on('disconnect', () => {
    setStatus('Disconnected', 'error');
  });

  state.socket.on('connect_error', (error) => {
    setStatus(`Connect error: ${error.message}`, 'error');
  });

  state.socket.on('presence:update', (payload) => {
    state.presenceByUserId.set(payload.userId, payload);
    renderPresenceSummary();
    renderConversations();
  });

  state.socket.on('typing:update', (payload) => {
    const typingSet =
      state.typingByConversationId.get(payload.conversationId) ?? new Set();

    if (payload.isTyping) {
      typingSet.add(payload.userId);
    } else {
      typingSet.delete(payload.userId);
    }

    state.typingByConversationId.set(payload.conversationId, typingSet);
    renderTypingIndicator();
  });

  state.socket.on('message:new', (payload) => {
    const message = payload.message;
    pushMessage(message.conversationId, message);
    renderMessages();
    loadConversations();

    if (message.senderId !== state.me?.id) {
      emitAck('receipt:delivered', {
        conversationId: message.conversationId,
        messageIds: [message.id],
      });
    }

    if (state.selectedConversationId === message.conversationId) {
      emitReadPointerIfPossible(message.conversationId);
    }
  });

  state.socket.on('message:ack', (payload) => {
    setStatus(`Delivered ${payload.clientMessageId}`);
  });

  state.socket.on('notification:new', (payload) => {
    state.notifications.unshift(payload.notification);
    renderNotifications();
  });

  state.socket.on('conversation:new', () => {
    void loadConversations().catch((error) => {
      setStatus(error.message, 'error');
    });
  });
}

async function emitAck(event, payload) {
  if (!state.socket) {
    throw new Error('Socket not connected');
  }

  const response = await new Promise((resolve) => {
    state.socket.emit(event, payload, resolve);
  });

  if (!response?.ok) {
    throw new Error(response?.error?.message ?? `Event ${event} failed`);
  }

  return response.data;
}

async function register() {
  const payload = {
    name: refs.registerName.value.trim(),
    email: refs.registerEmail.value.trim(),
    password: refs.registerPassword.value,
  };
  const result = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  await bootSession(result.accessToken);
}

async function login() {
  const payload = {
    email: refs.loginEmail.value.trim(),
    password: refs.loginPassword.value,
  };
  const result = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  await bootSession(result.accessToken);
}

async function bootSession(token) {
  setAuthToken(token);
  await hydrateSession();
  ensureSocket();
  renderAll();
}

async function hydrateSession() {
  if (!state.token) {
    state.me = null;
    state.conversations = [];
    state.notifications = [];
    return;
  }

  state.me = await api('/auth/me');
  await Promise.all([loadConversations(), loadNotifications()]);
}

async function loadConversations() {
  if (!state.token) {
    return;
  }
  state.conversations = await api('/conversations');
  renderConversations();
}

async function loadNotifications() {
  if (!state.token) {
    return;
  }
  const response = await api('/notifications?limit=25');
  state.notifications = response.items;
  renderNotifications();
}

function pushMessage(conversationId, message) {
  const messages = state.messagesByConversationId.get(conversationId) ?? [];
  const exists = messages.some((item) => item.id === message.id);
  if (exists) {
    return;
  }
  messages.push(message);
  messages.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  state.messagesByConversationId.set(conversationId, messages);
}

async function selectConversation(conversationId) {
  state.selectedConversationId = conversationId;
  renderConversations();
  renderThreadHeader();

  const history = await api(`/conversations/${conversationId}/messages?limit=50`);
  state.messagesByConversationId.set(conversationId, [...history.items].reverse());
  renderMessages();

  await joinConversation(conversationId);
  emitReadPointerIfPossible(conversationId);
}

async function joinConversation(conversationId) {
  if (!state.socket) {
    return;
  }
  await emitAck('conversation:join', { conversationId });
}

function getSelectedMessages() {
  if (!state.selectedConversationId) {
    return [];
  }
  return state.messagesByConversationId.get(state.selectedConversationId) ?? [];
}

function emitReadPointerIfPossible(conversationId) {
  if (!state.socket || !state.me) {
    return;
  }

  const messages = state.messagesByConversationId.get(conversationId) ?? [];
  const readCandidate = [...messages]
    .reverse()
    .find((message) => message.senderId !== state.me.id);

  if (!readCandidate) {
    return;
  }

  void emitAck('receipt:read', {
    conversationId,
    lastReadMessageId: readCandidate.id,
  }).catch((error) => {
    setStatus(error.message, 'error');
  });
}

function scheduleTyping() {
  if (!state.socket || !state.selectedConversationId) {
    return;
  }

  if (!state.typingDraftActive) {
    state.typingDraftActive = true;
    void emitAck('typing:start', {
      conversationId: state.selectedConversationId,
    }).catch((error) => setStatus(error.message, 'error'));
  }

  if (state.typingDraftTimeout) {
    clearTimeout(state.typingDraftTimeout);
  }

  state.typingDraftTimeout = setTimeout(() => {
    if (!state.socket || !state.selectedConversationId) {
      return;
    }
    state.typingDraftActive = false;
    void emitAck('typing:stop', {
      conversationId: state.selectedConversationId,
    }).catch((error) => setStatus(error.message, 'error'));
  }, 1400);
}

async function sendMessage() {
  if (!state.selectedConversationId) {
    setStatus('Select a conversation first', 'error');
    return;
  }

  const body = refs.messageInput.value.trim();
  if (!body) {
    return;
  }

  const mentionMatches = [...body.matchAll(/@([a-fA-F0-9]{24})/g)];
  const mentions = [...new Set(mentionMatches.map((match) => match[1].toLowerCase()))];

  const payload = {
    conversationId: state.selectedConversationId,
    clientMessageId: crypto.randomUUID(),
    body,
    mentions,
  };

  const data = await emitAck('message:send', payload);
  refs.messageInput.value = '';
  setStatus(`Sent ${data.messageId}`);
}

async function createDm() {
  const memberUserId = refs.dmUserId.value.trim();
  if (!memberUserId) {
    return;
  }

  await api('/conversations/dm', {
    method: 'POST',
    body: JSON.stringify({ memberUserId }),
  });
  refs.dmUserId.value = '';
  await loadConversations();
}

async function createGroup() {
  const memberUserIds = refs.groupMemberIds.value
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (memberUserIds.length === 0) {
    return;
  }

  await api('/conversations/group', {
    method: 'POST',
    body: JSON.stringify({
      name: refs.groupName.value.trim() || undefined,
      memberUserIds,
    }),
  });
  refs.groupName.value = '';
  refs.groupMemberIds.value = '';
  await loadConversations();
}

async function markNotificationRead(notificationId) {
  await api(`/notifications/${notificationId}/read`, {
    method: 'PATCH',
  });
  state.notifications = state.notifications.map((item) =>
    item.id === notificationId
      ? {
          ...item,
          readAt: new Date().toISOString(),
        }
      : item,
  );
  renderNotifications();
}

function renderThreadHeader() {
  const activeConversation = state.conversations.find(
    (item) => item.id === state.selectedConversationId,
  );

  if (!activeConversation) {
    refs.threadTitle.textContent = 'Select a conversation';
    return;
  }

  const summaryParts = [
    activeConversation.type.toUpperCase(),
    `members:${activeConversation.memberCount}`,
    activeConversation.id.slice(-8),
  ];
  refs.threadTitle.textContent = summaryParts.join(' · ');
}

function renderConversations() {
  refs.conversationsList.innerHTML = '';
  for (const conversation of state.conversations) {
    const item = document.createElement('li');
    item.className = `conversation-item ${
      conversation.id === state.selectedConversationId ? 'active' : ''
    }`;

    const button = document.createElement('button');
    button.innerHTML = `
      <div><strong>${conversation.type.toUpperCase()}</strong></div>
      <div class="mono">${conversation.id}</div>
      <div class="muted">${conversation.memberCount} members</div>
    `;
    button.onclick = () => {
      void selectConversation(conversation.id).catch((error) => {
        setStatus(error.message, 'error');
      });
    };
    item.append(button);
    refs.conversationsList.append(item);
  }
}

function renderMessages() {
  const messages = getSelectedMessages();
  refs.messagesList.innerHTML = '';

  if (!state.selectedConversationId) {
    refs.messagesList.innerHTML = '<p class="muted">No conversation selected.</p>';
    return;
  }

  if (messages.length === 0) {
    refs.messagesList.innerHTML = '<p class="muted">No messages yet.</p>';
    return;
  }

  for (const message of messages) {
    const item = document.createElement('article');
    item.className = `message ${message.senderId === state.me?.id ? 'mine' : ''}`;
    const mentionDisplay = message.mentions?.length
      ? `<div class="muted mono">mentions: ${message.mentions.join(', ')}</div>`
      : '';
    const deletionDisplay = message.deletedAt
      ? '<span class="badge">deleted</span>'
      : message.editedAt
        ? '<span class="badge">edited</span>'
        : '';

    item.innerHTML = `
      <div class="meta">
        <strong class="mono">${message.senderId}</strong>
        <span class="muted">${new Date(message.createdAt).toLocaleTimeString()}</span>
      </div>
      <div>${escapeHtml(message.body)}</div>
      ${mentionDisplay}
      ${deletionDisplay}
    `;
    refs.messagesList.append(item);
  }

  refs.messagesList.scrollTop = refs.messagesList.scrollHeight;
}

function renderTypingIndicator() {
  if (!state.selectedConversationId || !state.me) {
    refs.typingIndicator.textContent = '';
    return;
  }

  const typingSet = state.typingByConversationId.get(state.selectedConversationId) ?? new Set();
  const typingUsers = [...typingSet].filter((userId) => userId !== state.me.id);

  refs.typingIndicator.textContent =
    typingUsers.length > 0 ? `Typing: ${typingUsers.join(', ')}` : '';
}

function renderPresenceSummary() {
  refs.presenceSummary.innerHTML = '';
  for (const [userId, status] of state.presenceByUserId.entries()) {
    const chip = document.createElement('span');
    chip.className = 'chip mono';
    chip.textContent = `${userId.slice(-6)}:${status.status}`;
    refs.presenceSummary.append(chip);
  }
}

function renderNotifications() {
  refs.notificationsList.innerHTML = '';

  if (state.notifications.length === 0) {
    refs.notificationsList.innerHTML = '<li class="muted">No notifications.</li>';
    return;
  }

  for (const notification of state.notifications) {
    const item = document.createElement('li');
    item.className = `notification-item ${notification.readAt ? '' : 'unread'}`;

    const preview = notification.payload?.preview ?? '';
    item.innerHTML = `
      <div class="notification-meta">
        <strong>${notification.type}</strong>
        <span class="muted">${new Date(notification.createdAt).toLocaleTimeString()}</span>
      </div>
      <p>${escapeHtml(String(preview))}</p>
      <p class="mono">${notification.payload?.conversationId ?? ''}</p>
    `;

    if (!notification.readAt) {
      const markButton = document.createElement('button');
      markButton.className = 'ghost';
      markButton.textContent = 'Mark read';
      markButton.onclick = () => {
        void markNotificationRead(notification.id).catch((error) => {
          setStatus(error.message, 'error');
        });
      };
      item.append(markButton);
    }

    refs.notificationsList.append(item);
  }
}

function renderUser() {
  if (!state.me) {
    refs.currentUser.textContent = 'No active user';
    return;
  }
  refs.currentUser.innerHTML = `
    <strong>${state.me.email}</strong><br />
    <span class="mono">userId: ${state.me.id}</span>
  `;
}

function renderAll() {
  renderUser();
  renderThreadHeader();
  renderConversations();
  renderMessages();
  renderTypingIndicator();
  renderPresenceSummary();
  renderNotifications();
}

function resetClientState() {
  state.me = null;
  state.conversations = [];
  state.selectedConversationId = null;
  state.messagesByConversationId.clear();
  state.typingByConversationId.clear();
  state.presenceByUserId.clear();
  state.notifications = [];
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

refs.registerButton.onclick = () => {
  void register().catch((error) => setStatus(error.message, 'error'));
};

refs.loginButton.onclick = () => {
  void login().catch((error) => setStatus(error.message, 'error'));
};

refs.logoutButton.onclick = () => {
  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }
  setAuthToken(null);
  resetClientState();
  renderAll();
  setStatus('Logged out');
};

refs.createDmButton.onclick = () => {
  void createDm().catch((error) => setStatus(error.message, 'error'));
};

refs.createGroupButton.onclick = () => {
  void createGroup().catch((error) => setStatus(error.message, 'error'));
};

refs.sendButton.onclick = () => {
  void sendMessage().catch((error) => setStatus(error.message, 'error'));
};

refs.messageInput.addEventListener('input', () => {
  scheduleTyping();
});

refs.messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendMessage().catch((error) => setStatus(error.message, 'error'));
  }
});

async function bootstrap() {
  if (!state.token) {
    setStatus('Not authenticated');
    renderAll();
    return;
  }

  try {
    await hydrateSession();
    ensureSocket();
    setStatus('Authenticated');
    renderAll();
  } catch (error) {
    setStatus(error.message, 'error');
    setAuthToken(null);
    resetClientState();
    renderAll();
  }
}

void bootstrap();
