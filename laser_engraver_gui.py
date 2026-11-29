import tkinter as tk
from tkinter import ttk, filedialog, messagebox
from PIL import Image, ImageTk, ImageOps
import math 

class LaserEngraverGUI:
    def __init__(self, root):
        self.root = root
        root.title('Laser Engraver - Prototype')
        root.geometry('950x730')
        self.original = None
        self.preview_photo = None
        self.commands = []
        self.progress_after = None
        self.step = 0
        self.width = tk.StringVar(value='100')
        self.height = tk.StringVar(value='100')
        self.feed = tk.StringVar(value='1000')
        self.power = tk.StringVar(value='255')
        self.resolution = tk.StringVar(value='0.5')
        self.status = tk.StringVar(value='Upload a PNG to begin')
        self.time_left = tk.StringVar(value='✦ Estimated wait time: --:-- (simulation only)')

        # Midnight-blue + violet palette; Trebuchet MS gives a friendly, rounded feel.
        bg = '#0B1230'
        panel = '#172044'
        input_bg = '#25305B'
        text = '#F4F0FF'
        muted = '#B9B5D8'
        purple = '#A78BFA'
        cyan = '#67E8F9'
        font = 'Trebuchet MS'
        root.configure(bg=bg)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('App.TFrame', background=bg)
        style.configure('Panel.TLabelframe', background=panel, bordercolor='#414075', relief='flat')
        style.configure('Panel.TLabelframe.Label', background=panel, foreground=purple,
                        font=(font, 12, 'bold'))
        style.configure('Panel.TLabel', background=panel, foreground=text, font=(font, 10))
        style.configure('Muted.TLabel', background=panel, foreground=muted, font=(font, 10))
        style.configure('App.TLabel', background=bg, foreground=text, font=(font, 11))
        style.configure('Title.TLabel', background=bg, foreground=text, font=(font, 23, 'bold'))
        style.configure('ETA.TLabel', background=bg, foreground=cyan, font=(font, 12, 'bold'))
        style.configure('Purple.TButton', background='#7253C9', foreground='white',
                        borderwidth=0, padding=(12, 9), font=(font, 10, 'bold'))
        style.map('Purple.TButton', background=[('active', '#9375E8'), ('pressed', '#6040BA')])
        style.configure('Blue.TButton', background='#274C87', foreground='white',
                        borderwidth=0, padding=(12, 9), font=(font, 10, 'bold'))
        style.map('Blue.TButton', background=[('active', '#3767AE')])
        style.configure('Dark.TEntry', fieldbackground=input_bg, foreground=text,
                        bordercolor='#50558B', insertcolor=text, padding=5,
                        font=(font, 10))
        style.configure('Violet.Horizontal.TProgressbar', background=purple,
                        troughcolor='#25305B', borderwidth=0, thickness=18)

        main = ttk.Frame(root, padding=18, style='App.TFrame')
        main.pack(fill='both', expand=True)
        ttk.Label(main, text='✦  Laser Engraver Studio', style='Title.TLabel').pack(anchor='w', pady=(0, 15))
        body = ttk.Frame(main, style='App.TFrame')
        body.pack(fill='both', expand=True)
        left = ttk.LabelFrame(body, text='✦  Design settings', padding=15, style='Panel.TLabelframe')
        left.pack(side='left', fill='y', padx=(0, 14))
        ttk.Button(left, text='＋  Upload PNG', command=self.upload, style='Purple.TButton').pack(fill='x', pady=(0, 13))
        for label, var in [('Width (mm)', self.width), ('Height (mm)', self.height),
                           ('Feed rate (mm/min)', self.feed), ('Max laser power (S)', self.power),
                           ('Pixel pitch (mm)', self.resolution)]:
            ttk.Label(left, text=label, style='Panel.TLabel').pack(anchor='w')
            ttk.Entry(left, textvariable=var, width=25, style='Dark.TEntry').pack(fill='x', pady=(3, 10))
        for label, callback, button_style in [
            ('✧  Update Preview', self.update_preview, 'Blue.TButton'),
            ('⇩  Export G-code', self.export, 'Purple.TButton'),
            ('▶  Simulate Engraving', self.simulate, 'Purple.TButton'),
            ('■  Stop Simulation', self.stop, 'Blue.TButton'),
            ('Exit', self.close, 'Blue.TButton')
        ]:
            ttk.Button(left, text=label, command=callback, style=button_style).pack(fill='x', pady=4)
        right = ttk.LabelFrame(body, text='✧  Grayscale engraving preview',
                               padding=14, style='Panel.TLabelframe')
        right.pack(side='left', fill='both', expand=True)
        self.image_label = ttk.Label(right, text='Upload a PNG to see your design ✨',
                                     anchor='center', style='Muted.TLabel')
        self.image_label.pack(fill='both', expand=True)
        self.dim_label = ttk.Label(right, text='', style='Panel.TLabel')
        self.dim_label.pack(pady=7)
        ttk.Label(main, textvariable=self.status, style='App.TLabel').pack(anchor='w', pady=(14, 6))
        # The estimated wait time intentionally appears ABOVE the loading bar.
        self.eta_label = ttk.Label(main, textvariable=self.time_left, style='ETA.TLabel')
        self.eta_label.pack(anchor='w', pady=(0, 8))
        self.progress = ttk.Progressbar(main, mode='determinate', maximum=100,
                                        style='Violet.Horizontal.TProgressbar')
        self.progress.pack(fill='x', pady=(0, 5))
        root.protocol('WM_DELETE_WINDOW', self.close)

    def upload(self):
        filename = filedialog.askopenfilename(filetypes=[('PNG files', '*.png')])
        if not filename:
            return
        try:
            with Image.open(filename) as image:
                # Composite transparent PNGs over white rather than black.
                rgba = image.convert('RGBA')
                base = Image.new('RGBA', rgba.size, 'white')
                self.original = Image.alpha_composite(base, rgba).convert('RGB')
            self.update_preview()
            self.status.set(f'Loaded: {filename}')
        except Exception as exc:
            messagebox.showerror('Image error', str(exc))

    def settings(self):
        width, height = float(self.width.get()), float(self.height.get())
        feed, power, pitch = float(self.feed.get()), int(self.power.get()), float(self.resolution.get())
        if not all(math.isfinite(x) and x > 0 for x in (width, height, feed, pitch)):
            raise ValueError('Width, height, feed rate and pixel pitch must be positive finite numbers.')
        if not 0 <= power <= 1000:
            raise ValueError('Power must be between 0 and 1000; match it to your firmware.')
        nx, ny = max(1, round(width / pitch)), max(1, round(height / pitch))
        if nx * ny > 250000:
            raise ValueError('Too many pixels. Increase pixel pitch or reduce dimensions.')
        return width, height, feed, power, nx, ny

    def processed_image(self):
        if self.original is None:
            raise ValueError('Upload a PNG first.')
        width, height, feed, power, nx, ny = self.settings()
        gray = ImageOps.grayscale(self.original)
        gray = gray.resize((nx, ny), Image.Resampling.LANCZOS)
        return gray, width, height, feed, power

    def update_preview(self):
        try:
            gray, width, height, _, _ = self.processed_image()
            display = gray.copy()
            display.thumbnail((500, 410))
            self.preview_photo = ImageTk.PhotoImage(display)
            self.image_label.configure(image=self.preview_photo, text='')
            self.dim_label.configure(text=f'{width:g} x {height:g} mm  |  {gray.width} x {gray.height} pixels')
        except Exception as exc:
            messagebox.showerror('Preview error', str(exc))

    def make_gcode(self):
        gray, width, height, feed, max_power = self.processed_image()
        nx, ny = gray.size
        dx, dy = width / nx, height / ny
        lines = ['; Prototype raster engraving G-code', '; Verify firmware, travel limits, power and origin before use',
                 'G21', 'G90', 'M5', f'G0 X0 Y0']
        pixels = gray.load()
        for row in range(ny):
            y = (row + 0.5) * dy
            cols = range(nx) if row % 2 == 0 else range(nx - 1, -1, -1)
            for col in cols:
                x = (col + 0.5) * dx
                intensity = max(0, min(max_power, round((255 - pixels[col, row]) / 255 * max_power)))
                lines.append('M5')
                lines.append(f'G0 X{x:.3f} Y{y:.3f}')
                if intensity:
                    lines.append(f'M3 S{intensity}')
                    lines.append(f'G1 X{x + dx / 2:.3f} Y{y:.3f} F{feed:g}')
                    lines.append('M5')
        lines.extend(['M5', 'G0 X0 Y0', 'M2'])
        return lines

    def export(self):
        try:
            lines = self.make_gcode()
            filename = filedialog.asksaveasfilename(defaultextension='.gcode',
                filetypes=[('G-code files', '*.gcode'), ('Text files', '*.txt')])
            if filename:
                with open(filename, 'w', encoding='utf-8') as file:
                    file.write('\n'.join(lines) + '\n')
                self.status.set(f'Exported {len(lines)} G-code lines to {filename}')
        except Exception as exc:
            messagebox.showerror('G-code error', str(exc))

    def simulate(self):
        try:
            gray, width, height, feed, power = self.processed_image()
            # Approximate simulated time; not a machine ETA.
            self.total_seconds = max(1, math.ceil(gray.width * gray.height * (width / gray.width) / feed * 60))
            self.stop()
            self.step = 0
            self.progress['value'] = 0
            self.status.set('Simulation running (laser NOT connected)')
            self.tick()
        except Exception as exc:
            messagebox.showerror('Simulation error', str(exc))

    def tick(self):
        if self.step >= self.total_seconds:
            self.progress['value'] = 100
            self.time_left.set('✦ Simulation complete!')
            self.status.set('Simulation complete — no commands sent to hardware')
            self.progress_after = None
            return
        self.progress['value'] = self.step / self.total_seconds * 100
        remaining = self.total_seconds - self.step
        self.time_left.set(f'✦ Estimated wait time: {remaining // 60:02d}:{remaining % 60:02d} (simulation)')
        self.step += 1
        self.progress_after = self.root.after(1000, self.tick)

    def stop(self):
        if self.progress_after is not None:
            self.root.after_cancel(self.progress_after)
            self.progress_after = None
            self.status.set('Simulation stopped')

    def close(self):
        self.stop()
        self.root.destroy()

if __name__ == '__main__':
    root = tk.Tk()
    app = LaserEngraverGUI(root)
    root.mainloop()
