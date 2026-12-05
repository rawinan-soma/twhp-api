# Changelog

All notable changes to TWHP API for people who use or run it.

## Unreleased

### 2026-12-04 · [#94](https://github.com/rawinan-soma/twhp-api/pull/94) · closes #85, #86, #87, #88, #89

**ภาษาไทย**

ผู้ได้รับเชิญตั้งชื่อผู้ใช้เองและกรอกชื่อกับเบอร์โทรศัพท์ของตนเอง ผู้ดูแลระบบไม่ต้องกรอกข้อมูลส่วนตัวของคนที่เชิญอีกต่อไป

Changed
- ผู้ดูแลระบบเชิญเจ้าหน้าที่ด้วยอีเมล บทบาท และขอบเขตของบทบาทเท่านั้น ใน `POST /admins/invitations`
- คำขอเชิญที่ยังส่ง `firstName`, `lastName` หรือ `phoneNumber` มาจะถูกปฏิเสธ (400)
- ผู้ได้รับเชิญตั้งชื่อผู้ใช้ รหัสผ่าน ชื่อ นามสกุล และเบอร์โทรศัพท์ตอนตอบรับคำเชิญ ใน `POST /authentication/accept-invitation`
- ชื่อผู้ใช้ยาว 4–32 ตัว ใช้ได้เฉพาะ a-z, 0-9, จุด, ขีดล่าง และขีดกลาง
- ถ้าชื่อผู้ใช้ซ้ำกับบัญชีที่มีอยู่ (ไม่สนตัวพิมพ์เล็กใหญ่) จะได้ 400 `username already exists` และใช้ลิงก์เดิมลองชื่ออื่นได้
- ข้อผิดพลาดอื่นทุกกรณียังได้ 400 `invalid token` เหมือนเดิม
- อีเมล บทบาท และขอบเขต มาจากคำเชิญ ผู้ได้รับเชิญเปลี่ยนเองไม่ได้
- ลิงก์คำเชิญใช้ได้ 24 ชั่วโมง (เดิม 10 นาที) ทั้งตอนเชิญ ส่งใหม่ และแก้อีเมล
- อีเมลคำเชิญไม่แสดงชื่อผู้ใช้แล้ว และบอกว่าลิงก์ใช้ได้ 24 ชั่วโมง
- `GET /admins/staff` ไม่แสดงชื่อและเบอร์โทรศัพท์ของคำเชิญที่รอตอบรับหรือหมดอายุ รายการที่ตอบรับแล้วเหมือนเดิม

Removed
- ตาราง Invitations ไม่มีคอลัมน์ชื่อ นามสกุล และเบอร์โทรศัพท์แล้ว

สำหรับผู้ดูแลการ deploy
- API, worker และหน้าเว็บ (ฟอร์มเชิญและฟอร์มตอบรับ) ต้องออกพร้อมกัน ฟอร์มเก่าจะใช้งานไม่ได้
- สคริปต์ production ชุดใหม่ลบคำเชิญที่ยังรอตอบรับทั้งหมด ผู้ดูแลระบบต้องเชิญคนเหล่านั้นใหม่
- ลำดับ: สำรองข้อมูลก่อน แล้วรันสคริปต์ แล้ว deploy ทำตามขั้นตอนใน `docs/deployment.md` หัวข้อ "Releasing Invitations without the Admin's name and phone fields"
- หลังรันสคริปต์แล้ว ห้าม rollback ไปเวอร์ชันก่อนหน้าด้วยวิธีอื่น ดูรายละเอียดในเอกสารเดียวกัน

**English**

Invited staff now choose their own username and give their own name and phone number. The Admin no longer types the invited person's personal details.

Changed
- The Admin invites staff with the email, role, and role scope only, in `POST /admins/invitations`.
- An invite that still sends `firstName`, `lastName`, or `phoneNumber` is refused (400).
- The invited person sets the username, password, first name, last name, and phone number when accepting, in `POST /authentication/accept-invitation`.
- A username is 4–32 characters of a-z, 0-9, dot, underscore, and hyphen.
- A username that matches an existing account, ignoring case, returns 400 `username already exists`. The same link can then be used to try another username.
- Every other refusal still returns 400 `invalid token`.
- The email, role, and scope come from the invitation. The invited person cannot change them.
- Invitation links last 24 hours (was 10 minutes) when issued, resent, or sent after an email correction.
- The invitation email no longer shows a username, and says the link lasts 24 hours.
- `GET /admins/staff` leaves out the name and phone number of pending and expired invitations. Accepted entries are unchanged.

Removed
- The Invitations table no longer has the first name, last name, and phone number columns.

For people who deploy
- Release the API, the worker, and the frontend invite and accept forms together. The old forms stop working.
- A new production script deletes every pending invitation. The Admin must invite those people again.
- Order: back up first, then run the script, then deploy. Follow `docs/deployment.md`, section "Releasing Invitations without the Admin's name and phone fields".
- After the script has run, do not roll back to an earlier version by any other route. The same section explains why.
