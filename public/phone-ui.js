const $ = id => document.getElementById(id);
if (location.protocol === 'http:' && ['localhost','127.0.0.1'].includes(location.hostname)) {
  $('phone-open').hidden = false;
  async function refresh() {
    const list = $('phone-links'); list.replaceChildren();
    try {
      const res = await fetch('/api/phone', {cache:'no-store'});
      if (!res.ok) throw new Error('HTTP '+res.status);
      const data = await res.json();
      $('phone-status').textContent = data.links.length ? 'สแกน QR ด้วยกล้องมือถือ หรือคัดลอกลิงก์ หากไม่ได้ให้ลองรายการถัดไป' : data.error || (data.enabled ? 'กำลังเปิดเครือข่ายมือถือ' : 'ปิดโปรแกรมแล้วเปิด start.bat');
      for (const [index, link] of data.links.entries()) {
        const p = document.createElement('p');
        const input = document.createElement('input'); input.value = link; input.readOnly = true; input.size = 35;
        const button = document.createElement('button'); button.textContent = 'คัดลอก';
        button.onclick = async () => { try { await navigator.clipboard.writeText(link); button.textContent = 'คัดลอกแล้ว'; } catch { input.select(); button.textContent = 'เลือกข้อความแล้ว'; } };
        const qr = data.qr?.[index];
        if (qr) {
          const img = document.createElement('img');
          img.src = qr; img.alt = 'QR เชื่อมมือถือ'; img.width = 256; img.height = 256;
          list.append(img);
        }
        p.append(input, button); list.append(p);
      }
    } catch (e) { $('phone-status').textContent = 'ตรวจสอบเซิร์ฟเวอร์ไม่ได้: '+e.message; }
  }
  $('phone-open').onclick = () => { $('phone-dialog').showModal(); refresh(); };
  $('phone-refresh').onclick = refresh;
  $('phone-close').onclick = () => $('phone-dialog').close();
}
