import { useMemo, useState } from 'react';

const dateValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addDate = (value, days) => {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);
  return dateValue(date);
};
const displayDate = (value) => value
  ? new Date(`${value}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  : 'Date not set';
const today = () => dateValue(new Date());
const formatCurrency = (value) => Number(value || 0).toLocaleString('en-IN');

function rentalAvailabilityEnd(booking) {
  if (['Returned', 'Damaged'].includes(booking.returnStatus) && booking.returnedAt) return addDate(booking.returnedAt, 1);
  if (booking.returnStatus === 'Out' && booking.endDate <= today()) return '9999-12-31';
  return booking.endDate;
}

function RentalCalendar({
  dress,
  bookings,
  startDate,
  endDate,
  quantity,
  onSelectDate,
}) {
  const [month, setMonth] = useState(() => new Date(`${startDate}T12:00:00`));
  const [selectingReturn, setSelectingReturn] = useState(false);
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const monthLabel = month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const firstDay = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const purchased = bookings
    .filter((booking) => String(booking.dressId) === String(dress.id) && booking.mode === 'buy' && !['Cancelled', 'Rejected'].includes(booking.status))
    .reduce((total, booking) => total + booking.quantity, 0);

  const availabilityFor = (date) => {
    const reservedRentals = bookings
      .filter((booking) => String(booking.dressId) === String(dress.id)
        && booking.mode === 'rent'
        && !['Cancelled', 'Rejected'].includes(booking.status)
        && booking.startDate <= date
        && rentalAvailabilityEnd(booking) > date)
      .reduce((total, booking) => total + booking.quantity, 0);
    return Math.max(0, dress.stock - purchased - reservedRentals);
  };
  const dayCells = Array.from({ length: firstDay + daysInMonth }, (_, index) => {
    if (index < firstDay) return null;
    const day = index - firstDay + 1;
    return dateValue(new Date(year, monthIndex, day, 12));
  });

  const chooseDate = (value) => {
    const valueAvailability = availabilityFor(value);
    if (valueAvailability < Math.max(1, Number(quantity) || 1)) return;
    if (selectingReturn) {
      if (value <= startDate) {
        onSelectDate('start', value);
        onSelectDate('end', addDate(value, 1));
        setSelectingReturn(true);
        return;
      }
      onSelectDate('end', value);
      setSelectingReturn(false);
      return;
    }
    onSelectDate('start', value);
    onSelectDate('end', addDate(value, 1));
    setSelectingReturn(true);
  };

  return (
    <section className="rental-calendar customer-rental-calendar" aria-label="Rental availability calendar">
      <div className="rental-calendar-heading">
        <div><p className="eyebrow">LIVE INVENTORY</p><h3>Choose rental dates</h3></div>
        <div className="calendar-month-controls">
          <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(year, monthIndex - 1, 1, 12))}>‹</button>
          <b>{monthLabel}</b>
          <button type="button" aria-label="Next month" onClick={() => setMonth(new Date(year, monthIndex + 1, 1, 12))}>›</button>
        </div>
      </div>
      <div className="calendar-legend"><span><i className="available-dot" />Available</span><span><i className="booked-dot" />Fully booked</span><span><i className="selected-dot" />Selected</span></div>
      <div className="availability-calendar" role="grid" aria-label={monthLabel}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => <span className="calendar-weekday" role="columnheader" key={day}>{day}</span>)}
        {dayCells.map((value, index) => {
          if (!value) return <span className="calendar-empty-day" key={`empty-${index}`} />;
          const available = availabilityFor(value);
          const selected = value === startDate || value === endDate || (value > startDate && value < endDate);
          const disabled = value < today() || available < Math.max(1, Number(quantity) || 1);
          return (
            <button
              type="button"
              role="gridcell"
              key={value}
              disabled={disabled}
              className={`calendar-day ${disabled ? 'is-booked' : 'is-available'} ${selected ? 'is-selected' : ''}`}
              aria-label={`${displayDate(value)}, ${available} available`}
              onClick={() => chooseDate(value)}
            >
              <b>{Number(value.slice(-2))}</b><small>{available}</small>
            </button>
          );
        })}
      </div>
      <p className="calendar-selection-note">{selectingReturn ? 'Select your return date.' : 'Select a rental start date.'} Dates are held from pickup through the day before return.</p>
    </section>
  );
}

function AdminRentalCalendar({ bookings, onAction }) {
  const [view, setView] = useState('week');
  const [selectedDate, setSelectedDate] = useState(today);
  const [search, setSearch] = useState('');
  const [extendDates, setExtendDates] = useState({});
  const [expandedBooking, setExpandedBooking] = useState('');
  const rentals = useMemo(() => bookings.filter((booking) => booking.mode === 'rent'), [bookings]);
  const range = useMemo(() => {
    const date = new Date(`${selectedDate}T12:00:00`);
    if (view === 'day') return [selectedDate, addDate(selectedDate, 1)];
    if (view === 'month') {
      const start = dateValue(new Date(date.getFullYear(), date.getMonth(), 1, 12));
      return [start, dateValue(new Date(date.getFullYear(), date.getMonth() + 1, 1, 12))];
    }
    const monday = new Date(date);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const start = dateValue(monday);
    return [start, addDate(start, 7)];
  }, [selectedDate, view]);
  const filtered = rentals
    .filter((booking) => booking.startDate < range[1] && rentalAvailabilityEnd(booking) > range[0])
    .filter((booking) => `${booking.customerName} ${booking.dressName} ${booking.customerPhone || ''} ${booking.customerEmail || ''}`.toLowerCase().includes(search.toLowerCase()))
    .sort((first, second) => String(first.startDate).localeCompare(String(second.startDate)));

  const step = (amount) => {
    const date = new Date(`${selectedDate}T12:00:00`);
    if (view === 'day') date.setDate(date.getDate() + amount);
    else if (view === 'week') date.setDate(date.getDate() + amount * 7);
    else date.setMonth(date.getMonth() + amount);
    setSelectedDate(dateValue(date));
  };

  return (
    <div className="admin-content">
      <div className="admin-heading"><div><p className="eyebrow">RENTAL OPERATIONS</p><h1>Rental calendar</h1><p>Review reservations, availability, returns, and overdue costumes.</p></div><span className="collection-count">{rentals.length} rentals</span></div>
      <section className="panel-card rental-schedule-panel">
        <div className="rental-schedule-toolbar">
          <div className="calendar-month-controls"><button type="button" aria-label="Previous period" onClick={() => step(-1)}>‹</button><button type="button" onClick={() => setSelectedDate(today())}>Today</button><button type="button" aria-label="Next period" onClick={() => step(1)}>›</button><b>{displayDate(range[0])} – {displayDate(addDate(range[1], -1))}</b></div>
          <div className="rental-schedule-filters">
            <label className="visually-hidden" htmlFor="rental-calendar-view">Schedule view</label>
            <select id="rental-calendar-view" value={view} onChange={(event) => setView(event.target.value)}><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></select>
            <input aria-label="Filter rental schedule" placeholder="Search customer or costume" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
        </div>
        <div className="admin-rental-list">
          {filtered.length === 0 && <p className="booking-empty">No rentals in this period.</p>}
          {filtered.map((booking) => {
            const overdue = booking.status === 'Confirmed' && booking.returnStatus === 'Out' && booking.endDate < today();
            const pending = booking.status === 'Pending';
            const damaged = booking.returnStatus === 'Damaged';
            return (
              <article className="admin-rental-card" key={booking.id}>
                <div className="rental-card-topline"><span className={`status-pill rental-status ${overdue ? 'status-overdue' : `status-${String(booking.status).toLowerCase().replaceAll(' ', '-')}`}`}>{overdue ? 'Overdue' : booking.status === 'Confirmed' ? (damaged ? 'Damaged' : booking.returnStatus === 'Returned' ? 'Returned' : 'Rented') : booking.status}</span><small>{booking.bookingSource || 'Online'} · Qty {booking.quantity}</small></div>
                <div className="rental-card-details"><div><b>{booking.customerName}</b><span>{booking.customerPhone || booking.customerEmail}</span></div><div><b>{booking.dressName}</b><span>{booking.sizeProfileSnapshot ? `${booking.sizeProfileSnapshot.name} · Age ${booking.sizeProfileSnapshot.age} · Height ${booking.sizeProfileSnapshot.height} cm · Chest ${booking.sizeProfileSnapshot.chest} cm · Waist ${booking.sizeProfileSnapshot.waist} cm · Shoulder ${booking.sizeProfileSnapshot.shoulder} cm${booking.sizeProfileSnapshot.shoeSize ? ` · Shoe ${booking.sizeProfileSnapshot.shoeSize}` : ''}` : 'Size: Not specified'}</span></div><div><b>{displayDate(booking.startDate)} – {displayDate(booking.endDate)}</b><span>{overdue ? `Return overdue since ${displayDate(booking.endDate)}` : `₹${formatCurrency(booking.dailyRate)} / day · ${booking.rentalDays} days`}</span></div></div>
                {booking.sizeProfileSnapshot?.notes && <p className="rental-fitting-note">Fitting notes: {booking.sizeProfileSnapshot.notes}</p>}
                <div className="rental-admin-actions">
                  {pending && <><button type="button" className="primary-button compact-button" onClick={() => onAction(booking.id, 'approve')}>Approve</button><button type="button" className="danger-button compact-button" onClick={() => onAction(booking.id, 'reject')}>Reject</button></>}
                  {booking.status === 'Confirmed' && booking.returnStatus === 'Out' && <>
                    <button type="button" className="secondary-button compact-button" onClick={() => onAction(booking.id, 'return')}>Mark returned</button>
                    <button type="button" className="danger-button compact-button" onClick={() => onAction(booking.id, 'damage')}>Mark damaged</button>
                  </>}
                  {(pending || (booking.status === 'Confirmed' && booking.returnStatus === 'Out')) && <button type="button" className="text-button" onClick={() => setExpandedBooking(expandedBooking === String(booking.id) ? '' : String(booking.id))}>Modify / extend</button>}
                  {booking.status !== 'Cancelled' && booking.status !== 'Rejected' && booking.returnStatus !== 'Returned' && booking.returnStatus !== 'Damaged' && <button type="button" className="cancel-booking-button" onClick={() => onAction(booking.id, 'cancel')}>Cancel</button>}
                </div>
                {expandedBooking === String(booking.id) && <div className="rental-edit-forms">
                  <form onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); onAction(booking.id, 'modify', { startDate: data.get('startDate'), endDate: data.get('endDate'), quantity: Number(data.get('quantity')) }); }}>
                    <b>Modify dates or quantity</b><label>Pickup<input name="startDate" type="date" min={today()} defaultValue={booking.startDate} required /></label><label>Return<input name="endDate" type="date" min={addDate(booking.startDate, 1)} defaultValue={booking.endDate} required /></label><label>Qty<input name="quantity" type="number" min="1" defaultValue={booking.quantity} required /></label><button className="secondary-button compact-button">Save changes</button>
                  </form>
                  <form onSubmit={(event) => { event.preventDefault(); onAction(booking.id, 'extend', { endDate: extendDates[booking.id] || booking.endDate }); }}>
                    <b>Extend rental</b><label>New return date<input type="date" min={addDate(booking.endDate, 1)} value={extendDates[booking.id] || ''} onChange={(event) => setExtendDates((items) => ({ ...items, [booking.id]: event.target.value }))} required /></label><button className="secondary-button compact-button">Check & extend</button>
                  </form>
                </div>}
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function SizeProfiles({ profiles, onSave, onDelete }) {
  const emptyProfile = { name: '', age: '', height: '', chest: '', waist: '', shoulder: '', shoeSize: '', notes: '' };
  const [draft, setDraft] = useState(emptyProfile);
  const [editingId, setEditingId] = useState('');
  const [busy, setBusy] = useState(false);
  const update = (key, value) => setDraft((profile) => ({ ...profile, [key]: value }));
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    const saved = await onSave(draft, editingId);
    setBusy(false);
    if (saved) {
      setDraft(emptyProfile);
      setEditingId('');
    }
  };
  const edit = (profile) => {
    setDraft({ ...emptyProfile, ...profile });
    setEditingId(profile.id);
  };

  return (
    <section className="panel-card size-profiles-panel" id="my-size-profiles">
      <div className="panel-heading"><div><p className="eyebrow">FAMILY FITTING NOTES</p><h2>My Size Profiles</h2></div><span className="collection-count">{profiles.length} profiles</span></div>
      <p className="size-profile-intro">Save private measurements for each family member. Profiles are only visible to your account; a selected profile snapshot is shared with the store for that booking.</p>
      <div className="size-profile-grid">
        <form className="size-profile-form" onSubmit={submit}>
          <h3>{editingId ? 'Edit profile' : 'Add a family member'}</h3>
          <label className="form-label">Profile name<input required maxLength="80" value={draft.name} onChange={(event) => update('name', event.target.value)} placeholder="e.g. Aarav" /></label>
          <div className="measurement-fields">
            {['age', 'height', 'chest', 'waist', 'shoulder'].map((field) => <label className="form-label" key={field}>{field[0].toUpperCase() + field.slice(1)}{field !== 'age' && ' (cm)'}<input required type="number" min="1" max="300" step="any" value={draft[field]} onChange={(event) => update(field, event.target.value)} /></label>)}
          </div>
          <label className="form-label">Shoe size (optional)<input maxLength="30" value={draft.shoeSize} onChange={(event) => update('shoeSize', event.target.value)} /></label>
          <label className="form-label">Fitting notes<textarea maxLength="1000" rows="3" value={draft.notes} onChange={(event) => update('notes', event.target.value)} placeholder="Preferred fit, alterations, or other helpful notes" /></label>
          <div className="size-profile-form-actions"><button className="primary-button" disabled={busy}>{busy ? 'Saving…' : editingId ? 'Save changes' : 'Add size profile'}</button>{editingId && <button type="button" className="secondary-button" onClick={() => { setEditingId(''); setDraft(emptyProfile); }}>Cancel edit</button>}</div>
        </form>
        <div className="size-profile-list">
          {profiles.length === 0 && <div className="profile-empty">Your saved family profiles will appear here.</div>}
          {profiles.map((profile) => <article className="size-profile-card" key={profile.id}>
            <div className="size-profile-card-heading"><div><span className="profile-avatar">{profile.name.slice(0, 1)}</span><div><b>{profile.name}</b><small>Age {profile.age} · Height {profile.height} cm</small></div></div><span className="profile-size-badge">{profile.chest} cm chest</span></div>
            <div className="size-profile-measurements"><span>Waist <b>{profile.waist} cm</b></span><span>Shoulder <b>{profile.shoulder} cm</b></span>{profile.shoeSize && <span>Shoe <b>{profile.shoeSize}</b></span>}</div>
            {profile.notes && <p>{profile.notes}</p>}
            <div className="size-profile-card-actions"><button className="text-button" type="button" onClick={() => edit(profile)}>Edit</button><button className="text-button" type="button" onClick={() => onDelete(profile.id)}>Delete</button></div>
          </article>)}
        </div>
      </div>
    </section>
  );
}

function SchoolGroupBookings({ onSubmit, onLookup }) {
  const blankRequirement = () => ({ costumeName: '', quantity: 1, ageGroup: '', preferredSizes: '', mode: 'rent' });
  const [requirements, setRequirements] = useState([blankRequirement()]);
  const [submitted, setSubmitted] = useState(null);
  const [lookup, setLookup] = useState({ id: '', email: '' });
  const [lookupResult, setLookupResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [error, setError] = useState('');
  const updateRequirement = (index, key, value) => setRequirements((items) => items.map((item, position) => position === index ? { ...item, [key]: value } : item));
  const submit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const result = await onSubmit({ ...Object.fromEntries(formData), participants: Number(formData.get('participants')), requirements });
      setSubmitted(result);
      setRequirements([blankRequirement()]);
      form.reset();
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  };
  const checkStatus = async (event) => {
    event.preventDefault();
    setLookupBusy(true);
    try {
      setLookupResult(await onLookup(lookup));
    } catch (error) {
      setLookupResult({ error: error.message });
    } finally {
      setLookupBusy(false);
    }
  };

  return (
    <div className="admin-content school-enquiry-page">
      <div className="admin-heading"><div><p className="eyebrow">SCHOOLS · EVENTS · CELEBRATIONS</p><h1>School & group bookings</h1><p>Tell us about your event and our team will prepare a costume plan and quotation.</p></div><span className="collection-count">Bulk enquiries</span></div>
      <div className="school-booking-layout">
        <form className="panel-card school-enquiry-form" onSubmit={submit}>
          <div className="panel-heading"><div><p className="eyebrow">GROUP ENQUIRY</p><h2>Plan a magical event</h2></div></div>
          {submitted && <div className="enquiry-success" role="status"><b>Enquiry submitted successfully</b><span>Reference ID: <strong>{submitted.id}</strong></span><span>Save this ID and use your email to check status.</span></div>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="bulk-form-grid">
            <label className="form-label">School / organisation<input name="schoolName" required maxLength="150" /></label>
            <label className="form-label">Contact person<input name="contactName" required maxLength="120" /></label>
            <label className="form-label">Phone number<input name="phone" type="tel" required minLength="7" maxLength="30" /></label>
            <label className="form-label">Email address<input name="email" type="email" required /></label>
            <label className="form-label">Event name<input name="eventName" required maxLength="150" /></label>
            <label className="form-label">Event date<input name="eventDate" type="date" min={today()} required /></label>
            <label className="form-label">Participants<input name="participants" type="number" min="1" max="10000" required /></label>
            <label className="form-label">Delivery / pickup<select name="fulfillment" required><option value="pickup">Store pickup</option><option value="delivery">Delivery</option></select></label>
          </div>
          <div className="bulk-requirements-heading"><div><h3>Costume requirements</h3><span>Add one or more costumes and quantities.</span></div><button type="button" className="secondary-button" onClick={() => setRequirements((items) => [...items, blankRequirement()])}>+ Add costume</button></div>
          {requirements.map((requirement, index) => <div className="bulk-requirement-row" key={`requirement-${index}`}>
            <label className="form-label">Costume<input required maxLength="120" value={requirement.costumeName} onChange={(event) => updateRequirement(index, 'costumeName', event.target.value)} placeholder="e.g. Krishna costume" /></label>
            <label className="form-label">Quantity<input type="number" min="1" max="1000" required value={requirement.quantity} onChange={(event) => updateRequirement(index, 'quantity', Number(event.target.value))} /></label>
            <label className="form-label">Age group<input maxLength="80" value={requirement.ageGroup} onChange={(event) => updateRequirement(index, 'ageGroup', event.target.value)} placeholder="e.g. 6–8 years" /></label>
            <label className="form-label">Preferred sizes<input maxLength="250" value={requirement.preferredSizes} onChange={(event) => updateRequirement(index, 'preferredSizes', event.target.value)} placeholder="e.g. S: 10, M: 8" /></label>
            <label className="form-label">Booking type<select value={requirement.mode} onChange={(event) => updateRequirement(index, 'mode', event.target.value)}><option value="rent">Rent</option><option value="buy">Buy</option></select></label>
            {requirements.length > 1 && <button type="button" className="text-button remove-requirement" onClick={() => setRequirements((items) => items.filter((_, position) => position !== index))}>Remove</button>}
          </div>)}
          <label className="form-label">Additional instructions<textarea name="additionalInstructions" maxLength="2000" rows="4" placeholder="Timing, delivery location, special requirements…" /></label>
          <button className="primary-button" disabled={busy}>{busy ? 'Submitting…' : 'Submit group enquiry'}</button>
        </form>
        <aside className="panel-card enquiry-lookup-card">
          <p className="eyebrow">ALREADY ENQUIRED?</p><h2>Check your status</h2><p>Use the reference ID from your confirmation and the email used in the enquiry.</p>
          <form onSubmit={checkStatus}>
            <label className="form-label">Enquiry ID<input required value={lookup.id} onChange={(event) => setLookup((value) => ({ ...value, id: event.target.value }))} /></label>
            <label className="form-label">Email address<input required type="email" value={lookup.email} onChange={(event) => setLookup((value) => ({ ...value, email: event.target.value }))} /></label>
            <button className="secondary-button" disabled={lookupBusy}>{lookupBusy ? 'Checking…' : 'Check status'}</button>
          </form>
          {lookupResult && <div className={`enquiry-status-result ${lookupResult.error ? 'has-error' : ''}`}>{lookupResult.error ? lookupResult.error : <>Status: <b>{lookupResult.status}</b></>}</div>}
          <div className="enquiry-status-key"><span>Pending</span><span>Under Review</span><span>Quotation Sent</span><span>Confirmed</span><span>Processing</span><span>Completed</span></div>
        </aside>
      </div>
    </div>
  );
}

function AdminBulkEnquiries({ enquiries, dresses, bookings, onSave, onSend, onConvert }) {
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const selected = enquiries.find((enquiry) => enquiry.id === selectedId) || enquiries[0] || null;
  const [draft, setDraft] = useState(null);
  const active = draft?.id === selected?.id ? draft : selected;
  const selectEnquiry = (enquiry) => {
    setSelectedId(enquiry.id);
    setDraft({ ...enquiry, requirements: enquiry.requirements.map((item) => ({ ...item })) });
  };
  const patchLine = (index, field, value) => setDraft((current) => ({
    ...current,
    requirements: current.requirements.map((line, position) => position === index ? { ...line, [field]: value } : line),
  }));
  const lineTotal = (line) => (Number(line.quantity) || 0) * (Number(line.quotedUnitPrice) || 0);
  const subtotal = active?.requirements.reduce((total, line) => total + lineTotal(line), 0) || 0;
  const discount = Number(active?.quotation?.discount || 0);
  const delivery = Number(active?.quotation?.deliveryCharge || 0);
  const total = Math.max(0, subtotal - discount + delivery);
  const filtered = enquiries.filter((enquiry) => `${enquiry.schoolName} ${enquiry.eventName} ${enquiry.contactName} ${enquiry.status}`.toLowerCase().includes(search.toLowerCase()));
  const availability = (requirement) => {
    const dress = dresses.find((item) => item.name.toLowerCase() === requirement.costumeName.trim().toLowerCase());
    if (!dress) return 'Costume not found';
    const start = active.eventDate;
    const end = addDate(active.eventDate, 1);
    const purchased = bookings.filter((booking) => String(booking.dressId) === String(dress.id) && booking.mode === 'buy' && !['Cancelled', 'Rejected'].includes(booking.status)).reduce((count, booking) => count + booking.quantity, 0);
    const reserved = bookings.filter((booking) => String(booking.dressId) === String(dress.id) && booking.mode === 'rent' && !['Cancelled', 'Rejected'].includes(booking.status) && booking.startDate < end && rentalAvailabilityEnd(booking) > start).reduce((count, booking) => count + booking.quantity, 0);
    return `${Math.max(0, dress.stock - purchased - reserved)} available`;
  };

  return (
    <div className="admin-content bulk-admin-page">
      <div className="admin-heading"><div><p className="eyebrow">SCHOOLS & LARGE ORDERS</p><h1>School & group enquiries</h1><p>Review requirements, prepare quotations, record advances, and convert confirmed groups.</p></div><span className="collection-count">{enquiries.length} enquiries</span></div>
      <div className="bulk-admin-layout">
        <section className="panel-card bulk-enquiry-list">
          <label className="form-label">Search enquiries<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="School, event, contact" /></label>
          {filtered.length === 0 && <p className="booking-empty">No group enquiries yet.</p>}
          {filtered.map((enquiry) => <button type="button" className={`bulk-enquiry-list-item ${enquiry.id === active?.id ? 'selected' : ''}`} key={enquiry.id} onClick={() => selectEnquiry(enquiry)}>
            <span className="bulk-enquiry-list-top"><b>{enquiry.schoolName}</b><small className="status-pill">{enquiry.status}</small></span><span>{enquiry.eventName} · {displayDate(enquiry.eventDate)}</span><small>{enquiry.requirements.reduce((sum, item) => sum + item.quantity, 0)} costumes requested</small>
          </button>)}
        </section>
        {active ? <section className="panel-card bulk-enquiry-details">
          <div className="panel-heading"><div><p className="eyebrow">ENQUIRY {active.id}</p><h2>{active.schoolName}</h2></div><button type="button" className="secondary-button print-quote-button" onClick={() => window.print()}>Print quotation</button></div>
          <div className="bulk-contact-grid"><span><b>Contact</b>{active.contactName} · {active.phone} · {active.email}</span><span><b>Event</b>{active.eventName} · {displayDate(active.eventDate)}</span><span><b>Participants</b>{active.participants}</span><span><b>Fulfilment</b>{active.fulfillment === 'delivery' ? 'Delivery' : 'Store pickup'}</span></div>
          {active.additionalInstructions && <p className="bulk-instructions">{active.additionalInstructions}</p>}
          <div className="bulk-admin-lines">
            <div className="bulk-admin-line-heading"><span>Costume & requirements</span><span>Qty</span><span>Type</span><span>Price / piece</span><span>Stock check</span></div>
            {active.requirements.map((line, index) => <div className="bulk-admin-line" key={line.id || index}>
              <div><input aria-label={`Costume ${index + 1}`} value={line.costumeName} onChange={(event) => patchLine(index, 'costumeName', event.target.value)} /><small>{line.ageGroup || 'Age not specified'} · {line.preferredSizes || 'Sizes TBD'}</small></div>
              <input aria-label={`Quantity ${index + 1}`} type="number" min="1" value={line.quantity} onChange={(event) => patchLine(index, 'quantity', Number(event.target.value))} />
              <select aria-label={`Booking type ${index + 1}`} value={line.mode} onChange={(event) => patchLine(index, 'mode', event.target.value)}><option value="rent">Rent</option><option value="buy">Buy</option></select>
              <input aria-label={`Quoted price ${index + 1}`} type="number" min="0" value={line.quotedUnitPrice ?? ''} onChange={(event) => patchLine(index, 'quotedUnitPrice', Number(event.target.value))} />
              <span className="stock-check">{availability(line)}</span>
            </div>)}
          </div>
          <div className="quote-controls">
            <label className="form-label">Status<select value={active.status} onChange={(event) => setDraft((current) => ({ ...current, status: event.target.value }))}>{['Pending', 'Under Review', 'Quotation Sent', 'Confirmed', 'Processing', 'Completed', 'Rejected'].map((status) => <option key={status}>{status}</option>)}</select></label>
            <label className="form-label">Bulk discount<input type="number" min="0" value={active.quotation?.discount || 0} onChange={(event) => setDraft((current) => ({ ...current, quotation: { ...current.quotation, discount: Number(event.target.value) } }))} /></label>
            <label className="form-label">Delivery charge<input type="number" min="0" value={active.quotation?.deliveryCharge || 0} onChange={(event) => setDraft((current) => ({ ...current, quotation: { ...current.quotation, deliveryCharge: Number(event.target.value) } }))} /></label>
            <label className="form-label">Advance received<input type="number" min="0" max={total} value={active.quotation?.advancePaid || 0} onChange={(event) => setDraft((current) => ({ ...current, quotation: { ...current.quotation, advancePaid: Number(event.target.value) } }))} /></label>
          </div>
          <div className="quotation-totals"><span>Subtotal <b>₹{formatCurrency(subtotal)}</b></span><span>Discount <b>− ₹{formatCurrency(discount)}</b></span><span>Delivery <b>₹{formatCurrency(delivery)}</b></span><span>Quotation total <strong>₹{formatCurrency(total)}</strong></span><span>Balance due <strong>₹{formatCurrency(Math.max(0, total - Number(active.quotation?.advancePaid || 0)))}</strong></span></div>
          <div className="bulk-admin-actions"><button type="button" className="primary-button" onClick={() => onSave(active.id, { requirements: active.requirements, status: active.status, discount, deliveryCharge: delivery, advancePaid: Number(active.quotation?.advancePaid || 0) })}>Save enquiry & quotation</button>{active.status === 'Quotation Sent' && <button type="button" className="secondary-button" onClick={() => onSend(active.id)}>{active.quotation?.sentAt ? 'Resend quotation email' : 'Send quotation email'}</button>}{active.status === 'Confirmed' && <button type="button" className="secondary-button" onClick={() => onConvert(active.id)}>Convert to bookings</button>}</div>
        </section> : <section className="panel-card bulk-enquiry-details booking-empty">Select an enquiry to review its details.</section>}
      </div>
    </div>
  );
}

export { AdminBulkEnquiries, AdminRentalCalendar, RentalCalendar, SchoolGroupBookings, SizeProfiles };
