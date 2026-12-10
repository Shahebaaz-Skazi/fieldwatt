import React, { useEffect, useState } from 'react';
import { DashboardSkeleton } from '../components/Skeleton';
import api from '../utils/api';
import { Search, MapPin, Users, Calendar, Filter, CheckSquare, Square, Check, RefreshCw } from 'lucide-react';

const Assignment = () => {
  const [properties, setProperties] = useState([]);
  const [agents, setAgents] = useState([]);
  const [agentStatusMap, setAgentStatusMap] = useState({});
  const [societies, setSocieties] = useState([]);
  
  // Filter and selection options list
  const [mrus, setMrus] = useState([]);
  const [availableMonths, setAvailableMonths] = useState([]);
  
  // Selection states
  const [selectedPropIds, setSelectedPropIds] = useState(new Set());
  const [selectedAgentId, setSelectedAgentId] = useState(''); // Below-data agent filter to assign task
  
  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMru, setSelectedMru] = useState('all');
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedMonth, setSelectedMonth] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [selectedSocieties, setSelectedSocieties] = useState([]);
  const [societySearch, setSocietySearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [aboveAgentFilterId, setAboveAgentFilterId] = useState('all'); // Above data agent filter to view assigned data
  const [resolvedCycleId, setResolvedCycleId] = useState(null); // Resolved cycle ID for current search
  
  // Pagination states
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const PAGE_SIZE = 200;

  // UI states
  const [showSocietyDropdown, setShowSocietyDropdown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [message, setMessage] = useState({ text: '', type: '' });
  const [hasLoaded, setHasLoaded] = useState(false);

  const fetchMrusAndAgents = async () => {
    try {
      setLoading(true);
      setMessage({ text: '', type: '' });
      const [mrusData, agentsData, dashboardData] = await Promise.all([
        api.get('/admin/assignments/mrus'),
        api.get('/admin/agents'),
        api.get('/admin/dashboard'),
      ]);
      setMrus(mrusData);
      setAgents(agentsData.filter(a => a.is_active));

      // Build a map of agent_id -> status for quick lookup
      const statusMap = {};
      if (dashboardData?.agents) {
        dashboardData.agents.forEach(a => {
          statusMap[a.id] = {
            is_on_leave: a.is_on_leave,
            login_time: a.login_time,
            last_active: a.last_active,
            last_login: a.last_login,
          };
        });
      }
      setAgentStatusMap(statusMap);
      
      setSelectedMru('all');
      fetchMonthsForMru('all');
    } catch (err) {
      setMessage({ text: err.message || 'Failed to load filter metadata.', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const fetchMrusForPeriod = async (year, month) => {
    try {
      const params = (year && month) ? { year, month } : {};
      const mrusData = await api.get('/admin/assignments/mrus', { params });
      setMrus(mrusData);
    } catch (err) {
      console.error('Failed to load MRUs for period:', err);
    }
  };

  const fetchMonthsForMru = async (mru) => {
    if (!mru) return;
    try {
      const monthsData = await api.get('/admin/assignments/months', { params: { mru: mru || 'all' } });
      setAvailableMonths(monthsData);
      if (monthsData.length > 0 && !selectedYear) {
        setSelectedYear(monthsData[0].year.toString());
        setSelectedMonth(monthsData[0].month.toString());
      }
    } catch (err) {
      console.error('Failed to load months:', err);
    }
  };

  useEffect(() => {
    if (selectedYear && selectedMonth) {
      fetchMrusForPeriod(selectedYear, selectedMonth);
    }
  }, [selectedYear, selectedMonth]);

  const fetchSocietiesForImport = async (mru, year, month) => {
    if (!mru || !year || !month) return;
    try {
      const societiesData = await api.get('/admin/assignments/societies', {
        params: { mru, year, month }
      });
      setSocieties(societiesData);
      setSelectedSocieties([]); // reset society selections
    } catch (err) {
      console.error('Failed to load societies:', err);
    }
  };

  const fetchProperties = async (page = currentPage) => {
    if (!selectedMru || !selectedYear || !selectedMonth) {
      setMessage({ text: 'Please select Area (MRU), Year, and Month first.', type: 'error' });
      return;
    }
    try {
      setLoading(true);
      setMessage({ text: '', type: '' });
      const societiesQuery = selectedSocieties.join(',');
      const res = await api.get('/admin/assignments/search-properties', {
        params: {
          q: debouncedSearch,
          mru: selectedMru,
          year: selectedYear,
          month: selectedMonth,
          status: selectedStatus,
          societies: societiesQuery,
          agent_filter_id: aboveAgentFilterId,
          page,
          page_size: PAGE_SIZE,
        }
      });
      const props = res.properties || [];
      setProperties(props);
      setResolvedCycleId(res.cycleId);
      setTotalPages(res.total_pages || 1);
      setTotalCount(res.total || props.length);
      setCurrentPage(page);

      // Auto-check properties if their society is in selectedSocieties
      const nextSelection = new Set();
      if (selectedSocieties.length > 0) {
        props.forEach(p => {
          if (selectedSocieties.includes(p.society)) {
            nextSelection.add(p.id);
          }
        });
      }
      setSelectedPropIds(nextSelection);
    } catch (err) {
      setMessage({ text: err.message || 'Failed to search properties.', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMrusAndAgents();
  }, []);

  useEffect(() => {
    if (selectedMru) {
      fetchMonthsForMru(selectedMru);
    }
  }, [selectedMru]);

  useEffect(() => {
    if (selectedMru && selectedYear && selectedMonth) {
      fetchSocietiesForImport(selectedMru, selectedYear, selectedMonth);
    }
  }, [selectedMru, selectedYear, selectedMonth]);

  // Debounce search input — only fire backend query 400ms after user stops typing
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleShowData = () => {
    setHasLoaded(true);
    fetchProperties();
  };



  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowSocietyDropdown(false);
        setSocietySearch('');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSelectAll = (e) => {
    const next = new Set(selectedPropIds);
    if (e.target.checked) {
      properties.forEach(p => next.add(p.id));
    } else {
      properties.forEach(p => next.delete(p.id));
    }
    setSelectedPropIds(next);
  };

  const handleSelectProperty = (id) => {
    const next = new Set(selectedPropIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedPropIds(next);
  };

  const handleSocietyToggle = (society) => {
    if (selectedSocieties.includes(society)) {
      setSelectedSocieties(selectedSocieties.filter(s => s !== society));
    } else {
      setSelectedSocieties([...selectedSocieties, society]);
    }
  };

  const handleBulkAssign = async () => {
    if (selectedPropIds.size === 0) {
      setMessage({ text: 'Please select at least one property/flat to assign.', type: 'error' });
      return;
    }
    if (!selectedAgentId) {
      setMessage({ text: 'Please select an agent to assign the workload to.', type: 'error' });
      return;
    }

    try {
      setActionLoading(true);
      setMessage({ text: '', type: '' });
      
      const allIds = Array.from(selectedPropIds);
      const BATCH_SIZE = 200;
      let totalAssigned = 0;

      for (let i = 0; i < allIds.length; i += BATCH_SIZE) {
        const batch = allIds.slice(i, i + BATCH_SIZE);
        setMessage({ text: `Assigning ${Math.min(i + batch.length, allIds.length)} / ${allIds.length} properties...`, type: '' });
        const res = await api.post('/admin/assignments/bulk', {
          property_ids: batch,
          agent_id: selectedAgentId,
          ...(resolvedCycleId ? { cycle_id: resolvedCycleId } : {})
        });
        totalAssigned += (res.count || batch.length);
      }
      
      setMessage({ text: `Successfully assigned ${totalAssigned} properties.`, type: 'success' });
      setSelectedPropIds(new Set());
      fetchProperties();
    } catch (err) {
      setMessage({ text: err.message || 'Failed to complete bulk assignment.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleAssignAllMatching = async () => {
    if (!selectedAgentId) {
      setMessage({ text: 'Please select an agent to assign the workload to.', type: 'error' });
      return;
    }

    if (!window.confirm(`Are you sure you want to assign ALL ${totalCount} matching properties to this agent?`)) {
      return;
    }

    try {
      setActionLoading(true);
      setMessage({ text: 'Fetching all matching property IDs...', type: '' });
      const societiesQuery = selectedSocieties.join(',');
      const resIds = await api.get('/admin/assignments/search-properties-ids', {
        params: {
          q: debouncedSearch,
          mru: selectedMru,
          year: selectedYear,
          month: selectedMonth,
          status: selectedStatus,
          societies: societiesQuery,
          agent_filter_id: aboveAgentFilterId
        }
      });
      
      const allIds = resIds.ids || [];
      if (allIds.length === 0) {
        setMessage({ text: 'No properties found matching filters.', type: 'error' });
        return;
      }

      setMessage({ text: `Assigning ${allIds.length} properties...`, type: '' });
      
      const BATCH_SIZE = 200;
      let totalAssigned = 0;

      for (let i = 0; i < allIds.length; i += BATCH_SIZE) {
        const batch = allIds.slice(i, i + BATCH_SIZE);
        setMessage({ text: `Assigning ${Math.min(i + batch.length, allIds.length)} / ${allIds.length} properties...`, type: '' });
        const res = await api.post('/admin/assignments/bulk', {
          property_ids: batch,
          agent_id: selectedAgentId,
          ...(resolvedCycleId ? { cycle_id: resolvedCycleId } : {})
        });
        totalAssigned += (res.count || batch.length);
      }
      
      setMessage({ text: `Successfully assigned all ${totalAssigned} matching properties.`, type: 'success' });
      setSelectedPropIds(new Set());
      fetchProperties();
    } catch (err) {
      setMessage({ text: err.message || 'Failed to complete bulk assignment.', type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const getStatusBadge = (prop) => {
    if (!prop.assignment_id) {
      return <span className="badge badge-danger">Not Assigned</span>;
    }

    const code = prop.status_code;

    if (!code) {
      return <span className="badge" style={{ backgroundColor: '#3b82f6', color: '#fff' }}>
        Assigned to {prop.agent_name} — Not Visited Yet
      </span>;
    }

    if (code === 'reading_taken') {
      return <span className="badge badge-success">
        ✓ Reading Done {prop.reading_value ? `(${prop.reading_value})` : ''}
      </span>;
    }

    const labelMap = {
      'door_locked':     { bg: '#f59e0b', text: '🔒 Door Locked' },
      'not_reachable':   { bg: '#f59e0b', text: '📵 Not Reachable' },
      'access_denied':   { bg: '#ef4444', text: '❌ Access Denied' },
      'meter_not_found': { bg: '#8b5cf6', text: '🔍 Meter Not Found' },
      'meter_damaged':   { bg: '#ef4444', text: '⚠️ Meter Damaged' },
      'revisit_needed':  { bg: '#f59e0b', text: '🔄 Needs Revisit' },
      'vacant_property': { bg: '#6b7280', text: '🏚️ Vacant Property' },
    };

    const match = labelMap[code];
    if (match) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
          <span className="badge" style={{ backgroundColor: match.bg, color: '#fff' }}>
            {match.text}
          </span>
          {prop.agent_name && (
            <span style={{ fontSize: '11px', color: 'var(--muted)' }}>
              Assigned: <strong style={{ color: 'var(--text)' }}>{prop.agent_name}</strong>
            </span>
          )}
        </div>
      );
    }

    return <span className="badge" style={{ backgroundColor: '#3b82f6', color: '#fff' }}>
      Assigned to {prop.agent_name} — Not Visited Yet
    </span>;
  };



  const getAgentStatusLabel = (agentId) => {
    const s = agentStatusMap[agentId];
    if (!s) return '';
    if (s.is_on_leave) return ' 🔴 On Leave';
    if (s.login_time) {
      const lastActive = new Date(s.last_active || s.login_time);
      const minutesAgo = Math.floor((Date.now() - lastActive) / 60000);
      if (minutesAgo < 60) return ` 🟢 Active ${minutesAgo}m ago`;
      if (minutesAgo < 1440) return ` 🟡 Last seen ${Math.floor(minutesAgo / 60)}h ago`;
    }
    if (s.last_login) {
      const d = new Date(s.last_login);
      return ` ⚫ Last login: ${d.toLocaleDateString('en-IN')}`;
    }
    return ' ⚫ Never logged in';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Bulk Workload Assignment</h1>
          <p style={{ color: 'var(--muted)', fontSize: '13px', marginTop: '4px' }}>
            Filter properties by society, status, or search query and allocate them directly to agents.
          </p>
        </div>
      </div>

      {message.text && (
        <div style={{
          padding: '16px',
          background: message.type === 'error' ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)',
          color: message.type === 'error' ? 'var(--accent4)' : '#10b981',
          borderRadius: '8px',
          border: `1px solid ${message.type === 'error' ? 'var(--accent4)' : '#10b981'}`,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center'
        }}>
          <span>{message.text}</span>
          <button onClick={() => setMessage({ text: '', type: '' })} className="btn btn-secondary" style={{ padding: '2px 8px' }}>Dismiss</button>
        </div>
      )}

      {/* Bulk actions and filters header */}
      <div style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: '12px',
        padding: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px'
      }}>
        {/* Row 1: Filters */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px' }}>
          
          {/* Area (MRU) Dropdown */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><MapPin size={14} /> Area (MRU)</label>
            <select
              className="form-input"
              value={selectedMru}
              onChange={(e) => setSelectedMru(e.target.value)}
              style={{ cursor: 'pointer' }}
            >
              <option value="">-- Select MRU --</option>
              <option value="all">-- All Areas --</option>
              {mrus.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>

          {/* Year Dropdown */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Calendar size={14} /> Year</label>
            <select
              className="form-input"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              style={{ cursor: 'pointer' }}
            >
              <option value="">-- Select Year --</option>
              {Array.from(new Set(availableMonths.map(m => m.year))).map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>

          {/* Month Dropdown */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Calendar size={14} /> Month</label>
            <select
              className="form-input"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              style={{ cursor: 'pointer' }}
            >
              <option value="">-- Select Month --</option>
              {availableMonths
                .filter(m => m.year.toString() === selectedYear)
                .map(m => {
                  const date = new Date(2000, m.month - 1);
                  const monthName = date.toLocaleString('default', { month: 'long' });
                  return (
                    <option key={m.month} value={m.month}>{monthName}</option>
                  );
                })}
            </select>
          </div>

          {/* Society Dropdown Multi-Select */}
          <div className="form-group" style={{ margin: 0, position: 'relative' }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><MapPin size={14} /> Societies</label>
            <button
              type="button"
              className="form-input"
              onClick={() => setShowSocietyDropdown(!showSocietyDropdown)}
              style={{
                background: 'var(--bg-input)',
                textAlign: 'left',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                cursor: 'pointer'
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedSocieties.length === 0 
                  ? 'All Societies' 
                  : `${selectedSocieties.length} Selected (${selectedSocieties.slice(0, 2).join(', ')}${selectedSocieties.length > 2 ? '...' : ''})`}
              </span>
              <span style={{ fontSize: '10px' }}>▼</span>
            </button>

            {showSocietyDropdown && (
              <>
                <div style={{
                  position: 'fixed',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 9998
                }} onClick={() => { setShowSocietyDropdown(false); setSocietySearch(''); }} />
                
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  backgroundColor: 'var(--surface, #ffffff)',
                  border: '1px solid var(--border)',
                  borderRadius: '8px',
                  boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -2px rgba(0,0,0,0.05)',
                  zIndex: 9999,
                  maxHeight: '260px',
                  overflowY: 'auto',
                  padding: '8px',
                  marginTop: '4px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px'
                }}>
                  {/* Inline Search Input */}
                  <input
                    type="text"
                    placeholder="Search society..."
                    value={societySearch}
                    onChange={(e) => setSocietySearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const matched = societies
                          .map(s => typeof s === 'string' ? { society: s, total_count: 0, assigned_count: 0 } : s)
                          .filter(s => s && s.society)
                          .filter(s => s.society.toLowerCase().includes(societySearch.toLowerCase()));
                        if (matched.length > 0) {
                          handleSocietyToggle(matched[0].society);
                          setSocietySearch('');
                        }
                      } else if (e.key === 'Escape') {
                        setShowSocietyDropdown(false);
                        setSocietySearch('');
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '6px 10px',
                      marginBottom: '4px',
                      border: '1px solid var(--border)',
                      borderRadius: '4px',
                      fontSize: '12px',
                      backgroundColor: 'var(--bg-input, #f3f4f6)',
                      color: 'var(--text, #111827)',
                      boxSizing: 'border-box'
                    }}
                    autoFocus
                  />

                  {(() => {
                    const normalized = societies
                      .map(s => typeof s === 'string' ? { society: s, total_count: 0, assigned_count: 0 } : s)
                      .filter(s => s && s.society);
                    const filtered = normalized.filter(s => s.society.toLowerCase().includes(societySearch.toLowerCase()));
                    const areAllSelected = filtered.length > 0 && filtered.every(s => selectedSocieties.includes(s.society));
                    
                    if (filtered.length === 0) {
                      return <div style={{ color: 'var(--muted)', padding: '8px', fontSize: '12px' }}>No societies match search query</div>;
                    }

                    return (
                      <>
                        {/* Select All Toggle */}
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '6px 8px',
                            borderRadius: '4px',
                            cursor: 'pointer',
                            fontSize: '13px',
                            fontWeight: '600',
                            borderBottom: '1px solid var(--border)',
                            paddingBottom: '8px',
                            marginBottom: '4px',
                            color: 'var(--text)'
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={areAllSelected}
                            onChange={() => {
                              if (areAllSelected) {
                                setSelectedSocieties(selectedSocieties.filter(s => !filtered.map(x => x.society).includes(s)));
                              } else {
                                const union = Array.from(new Set([...selectedSocieties, ...filtered.map(x => x.society)]));
                                setSelectedSocieties(union);
                              }
                            }}
                            style={{ cursor: 'pointer' }}
                          />
                          <span>Select All ({filtered.length})</span>
                        </label>

                        {/* List items with assignment count status colors */}
                        {filtered.map(soc => {
                          const isFullyAssigned = soc.total_count > 0 && soc.assigned_count === soc.total_count;
                          const isPartiallyAssigned = soc.assigned_count > 0 && soc.assigned_count < soc.total_count;
                          let statusColor = 'var(--text)';
                          if (isFullyAssigned) statusColor = '#10b981'; // Green
                          else if (isPartiallyAssigned) statusColor = '#f59e0b'; // Orange/Yellow
                          
                          return (
                            <label
                              key={soc.society}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '6px 8px',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '13px',
                                color: selectedSocieties.includes(soc.society) ? '#10b981' : statusColor,
                                fontWeight: selectedSocieties.includes(soc.society) || isFullyAssigned || isPartiallyAssigned ? '600' : 'normal'
                              }}
                              className="hover-light"
                            >
                              <input
                                type="checkbox"
                                checked={selectedSocieties.includes(soc.society)}
                                onChange={() => handleSocietyToggle(soc.society)}
                                style={{ cursor: 'pointer' }}
                              />
                              <span>
                                {soc.society}
                                <span style={{ fontSize: '11px', color: 'var(--muted)', marginLeft: '6px' }}>
                                  ({soc.assigned_count}/{soc.total_count})
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </>
                    );
                  })()}
                </div>
              </>
            )}
          </div>

          {/* Above-Data Agent Filter */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Users size={14} /> Agent Filter</label>
            <select
              className="form-input"
              value={aboveAgentFilterId}
              onChange={(e) => setAboveAgentFilterId(e.target.value)}
              style={{ cursor: 'pointer' }}
            >
              <option value="all">All Agents</option>
              {agents.map(a => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          {/* Assignment Status */}
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Filter size={14} /> Assign Status</label>
            <select
              className="form-input"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              style={{ cursor: 'pointer' }}
            >
              <option value="all">All Properties</option>
              <option value="unassigned">Unassigned</option>
              <option value="assigned">Assigned</option>
              <option value="incomplete">Incomplete (Assigned, Not Done)</option>
              <option value="doorlocked">Door Locked</option>
              <option value="completed">Completed</option>
            </select>
          </div>

          {/* Show Data Button */}
          <div className="form-group" style={{ margin: 0, display: 'flex', alignItems: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleShowData}
              style={{ width: '100%', height: '40px', justifyContent: 'center' }}
            >
              Show Data
            </button>
          </div>

        </div>

        {/* Row 2: Search Query Input (keeps direct keystroke/debounce filters working) */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '16px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><Search size={14} /> Search properties within loaded list</label>
            <input
              type="text"
              className="form-input"
              placeholder="Search Name, BP No, or Address..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Properties Table & Pagination Controls */}
      {loading ? (
        <div style={{ color: 'var(--muted)', textAlign: 'center', padding: '60px' }}>
          <RefreshCw size={24} className="spin" style={{ margin: '0 auto 12px' }} />
          <span>Searching properties list...</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          
          {/* Scrollable fixed viewport container */}
          <div style={{ 
            maxHeight: '420px', 
            overflowY: 'auto', 
            border: '1px solid var(--border)', 
            borderRadius: '8px',
            backgroundColor: 'var(--surface)'
          }}>
            <table className="table" style={{ margin: 0 }}>
              <thead>
                <tr style={{ position: 'sticky', top: 0, zIndex: 10, backgroundColor: 'var(--surface)', borderBottom: '2px solid var(--border)' }}>
                  <th style={{ width: '40px', textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={properties.length > 0 && properties.every(p => selectedPropIds.has(p.id))}
                      onChange={handleSelectAll}
                      style={{ cursor: 'pointer' }}
                    />
                  </th>
                  <th>Consumer Details</th>
                  <th>BP / Meter No</th>
                  <th>Society</th>
                  <th>Area Location</th>
                  <th>Task Status</th>
                </tr>
              </thead>
              <tbody>
                {properties.length === 0 ? (
                  <tr>
                    <td colSpan="6" style={{ textAlign: 'center', color: 'var(--muted)', padding: '40px' }}>
                      No properties match your filter options.
                    </td>
                  </tr>
                ) : (
                  properties.map(prop => (
                    <tr
                      key={prop.id}
                      onClick={() => handleSelectProperty(prop.id)}
                      style={{ cursor: 'pointer', background: selectedPropIds.has(prop.id) ? 'rgba(59, 130, 246, 0.04)' : 'transparent' }}
                    >
                      <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedPropIds.has(prop.id)}
                          onChange={() => handleSelectProperty(prop.id)}
                          style={{ cursor: 'pointer' }}
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: '600', color: 'var(--text)' }}>{prop.consumer_name}</div>
                        <div style={{ color: 'var(--muted)', fontSize: '11px', marginTop: '2px' }}>{prop.address}</div>
                      </td>
                      <td>
                        <div style={{ fontWeight: '500' }}>{prop.bp_no || prop.serial_no}</div>
                        {prop.meter_no && <div style={{ color: 'var(--muted)', fontSize: '11px', marginTop: '2px' }}>Meter: {prop.meter_no}</div>}
                      </td>
                      <td style={{ color: 'var(--text)' }}>{prop.society || '-'}</td>
                      <td>{prop.area_name || '-'}</td>
                      <td>{getStatusBadge(prop)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Server-Side Pagination controls */}
          {totalPages > 1 && (
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '12px 16px',
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border)',
              borderRadius: '8px',
              marginTop: '4px'
            }}>
              <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                Showing page <b>{currentPage}</b> of <b>{totalPages}</b> (Showing {properties.length} rows of {totalCount.toLocaleString()} total match)
              </span>
              
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => fetchProperties(Math.max(currentPage - 1, 1))}
                  disabled={currentPage === 1 || loading}
                  className="btn btn-secondary"
                  style={{ padding: '6px 12px', fontSize: '13px', cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }}
                >
                  Previous
                </button>
                <button
                  onClick={() => fetchProperties(Math.min(currentPage + 1, totalPages))}
                  disabled={currentPage === totalPages || loading}
                  className="btn btn-secondary"
                  style={{ padding: '6px 12px', fontSize: '13px', cursor: currentPage === totalPages ? 'not-allowed' : 'pointer' }}
                >
                  Next
                </button>
              </div>
            </div>
          )}

          {/* Below-data assignment triggers */}
          <div style={{
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            padding: '20px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            marginTop: '16px'
          }}>
            <div style={{ color: 'var(--muted)', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckSquare size={16} />
              Selected <strong style={{ color: 'var(--text)' }}>{selectedPropIds.size.toLocaleString()}</strong> of <strong style={{ color: 'var(--text)' }}>{totalCount.toLocaleString()}</strong> total matching properties.
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text)' }}>Assign to Agent:</span>
              <select
                className="form-input"
                value={selectedAgentId}
                onChange={(e) => setSelectedAgentId(e.target.value)}
                style={{ width: '200px', cursor: 'pointer', height: '40px', padding: '0 12px' }}
              >
                <option value="">-- Choose Agent --</option>
                {agents.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              
              <button
                onClick={handleBulkAssign}
                disabled={actionLoading || selectedPropIds.size === 0 || !selectedAgentId}
                className="btn btn-primary"
                style={{ height: '40px', padding: '0 20px' }}
              >
                {actionLoading ? <RefreshCw size={16} className="spin" /> : <Check size={16} />}
                Assign Selected ({selectedPropIds.size})
              </button>
              
              {totalCount > PAGE_SIZE && (
                <button
                  onClick={handleAssignAllMatching}
                  disabled={actionLoading || totalCount === 0 || !selectedAgentId}
                  className="btn btn-primary"
                  style={{ height: '40px', padding: '0 20px', backgroundColor: '#10b981', borderColor: '#10b981' }}
                >
                  {actionLoading ? <RefreshCw size={16} className="spin" /> : <Check size={16} />}
                  Assign ALL {totalCount.toLocaleString()} Matching
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Assignment;
