
import tkinter as tk
#Aliyah was here

# Create the main window
window = tk.Tk()
window.title("My First GUI")
window.geometry("400x250")

# Add a welcome message
label = tk.Label(window, text="Welcome to My GUI!", font=("Arial", 16))
label.pack(pady=40)

# Create an Exit button
exit_button = tk.Button(
    window,
    text="Exit",
    command=window.destroy,
    font=("Arial", 12),
    width=12
)
exit_button.pack(pady=10)

# Display the window
window.mainloop()