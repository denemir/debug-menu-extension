// A small app for the browser shortcut tests. src/test/browser/browser.test.ts bundles it with esbuild.
import { configureStore, createSlice } from '@reduxjs/toolkit';
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider, useDispatch, useSelector } from 'react-redux';
import { applyMiddleware, combineReducers, legacy_createStore as createStore } from 'redux';

const orders = createSlice({ name: 'orders', initialState: { list: [] }, reducers: { added: (state, { payload }) => { state.list.push(payload); } } });
const user = createSlice({ name: 'user', initialState: { name: null }, reducers: { loggedIn: (state, { payload }) => { state.name = payload; } } });
const reducer = { orders: orders.reducer, user: user.reducer };
window.seen = [];
const spy = () => next => action => { window.seen.push(action.type); return next(action); };

const kind = new URLSearchParams(location.search).get('store');
const store = kind === 'plain' ? createStore(combineReducers(reducer), (window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ ?? (f => f))(applyMiddleware(spy)))
	: kind === 'closed' ? createStore(combineReducers(reducer))
	: configureStore({ reducer, middleware: usual => usual().concat(spy) });

function Login() {
	const dispatch = useDispatch();
	const [name, setName] = useState('');
	const [password, setPassword] = useState('');
	return h('form', { onSubmit: e => { e.preventDefault(); if (password === 'hunter2') { dispatch(user.actions.loggedIn(name)); } else { console.error(`Wrong password ${password}`); } } },
		h('label', null, 'User name *', h('input', { value: name, onChange: e => setName(e.target.value) })),
		h('label', { htmlFor: 'pw' }, 'Password'), h('input', { id: 'pw', type: 'password', value: password, onChange: e => setPassword(e.target.value) }),
		h('button', null, 'Log in'));
}

function Orders() {
	const dispatch = useDispatch();
	const list = useSelector(state => state.orders.list);
	const [form, setForm] = useState(null);
	const [menu, setMenu] = useState(false);
	const [saving, setSaving] = useState(false);
	const set = change => setForm(f => ({ ...f, ...change }));
	const save = () => { setSaving(true); setTimeout(() => { dispatch(orders.actions.added(form)); setForm(null); setSaving(false); }, 300); };
	return h('main', null, h('h1', null, 'Orders'),
		h('button', { onClick: () => setTimeout(() => setForm({ title: 'Untitled', size: 's', color: 'Red', due: '', gift: false }), 300) }, 'New order'),
		h('button', { onClick: () => { throw new Error('Export is broken'); } }, 'Export'),
		form && h('section', null,
			h('input', { placeholder: 'Title', value: form.title, onChange: e => set({ title: e.target.value }) }),
			h('select', { 'aria-label': 'Size', value: form.size, onChange: e => set({ size: e.target.value }) }, h('option', { value: 's' }, 'Small'), h('option', { value: 'l' }, 'Large')),
			h('div', { role: 'button', 'data-testid': 'color', onClick: () => setMenu(true) }, form.color),
			menu && h('ul', null, ['Red', 'Blue'].map(c => h('li', { key: c, role: 'option', onClick: () => { set({ color: c }); setMenu(false); } }, c))),
			h('label', null, 'Due', h('input', { type: 'date', value: form.due, onChange: e => set({ due: e.target.value }) })),
			h('label', null, h('input', { type: 'checkbox', checked: form.gift, onChange: e => set({ gift: e.target.checked }) }), 'Gift'),
			h('button', { disabled: !form.title || saving, onClick: save }, 'Save order')),
		saving && h('p', null, 'Saving…'),
		h('ul', { id: 'orders' }, list.map((o, i) => h('li', { key: i }, [o.title, o.size, o.color, o.due, o.gift ? 'gift' : 'no gift'].join(' / ')))));
}

const App = () => useSelector(state => state.user.name) ? h(Orders) : h(Login);
createRoot(document.getElementById('root')).render(h(Provider, { store }, h(App)));
